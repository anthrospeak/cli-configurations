const assessor = 'https://propertysearch.jeffco.us/api/';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ');
function check(ok, why) {
  if (!ok) throw Error(why);
}
function site(street, cityZip, county = 'Jefferson') {
  const locality = /^([A-Z .'-]+),? ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
    clean(cityZip).toUpperCase(),
  );
  const tokens = clean(street).toUpperCase().replace(/\./g, '').split(' ');
  const number = tokens.shift();
  check(locality && /^\d+[A-Z]?$/.test(number) && +number !== 0, 'Invalid property address');
  const dir = /^(N|NE|E|SE|S|SW|W|NW)$/;
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null;
  const unitAt = tokens.findIndex((t) => /^(?:UNIT|APT|STE|SUITE|#.*)$/.test(t));
  const unit =
    unitAt < 0
      ? null
      : tokens
          .splice(unitAt)
          .join(' ')
          .replace(/^(?:(?:UNIT|APT|STE|SUITE) )?#?\s*/, '');
  const post = tokens.length > 1 && dir.test(tokens.at(-1)) ? tokens.pop() : null;
  const suffixes =
    'St Dr Ave Pl Blvd Pkwy Rd Cir Sq Ct Way Trl Ln Ter Hwy Loop Run Aly Pt Path Pass Pike Vw Cv Rdg Xing Grv Bnd Hts Gln Park'.split(
      ' ',
    );
  const suffix = tokens.length > 1 && suffixes.find((s) => s.toUpperCase() === tokens.at(-1));
  if (suffix) tokens.pop();
  check(
    tokens.length &&
      (unitAt < 0 || /^[A-Z\d-]+$/.test(unit)) &&
      !tokens.some((t) => dir.test(t)) &&
      !tokens.slice(0, -1).some((t) => suffixes.some((s) => s.toUpperCase() === t)),
    'Ambiguous street or unit',
  );
  return {
    country_code: 'US',
    state_code: locality[2],
    county_name: county,
    city_name: locality[1],
    postal_code: locality[3],
    plus_four_postal_code: locality[4] || null,
    street_number: number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
  };
}

// The seed's GIS PIN is called AIN by the assessor. The latter's numeric PIN
// and opaque public property key must agree on all subsequent requests.
async function collect(id, read) {
  check(
    typeof id === 'string' && /^\d{2}-\d{3}-\d{2}-\d{3}$/.test(id),
    'Expected a Jefferson parcel ID string',
  );
  const lookup = await read('index', assessor + 'ain', { ain: [id] });
  const row = lookup.items?.[0];
  check(
    lookup.totalCount === 1 &&
      lookup.items.length === 1 &&
      row.ain === id &&
      /^\d+$/.test(row.pin) &&
      /^[\w-]+$/.test(row.uniquePropertyId),
    'Ambiguous or missing assessor match',
  );
  const { pin, uniquePropertyId: key } = row;
  async function api(name, path, root = assessor) {
    const data = await read(name, root + path);
    check(data.success === true && data.responseStatus === 200, 'Invalid response for ' + name);
    return data;
  }
  function verify(p) {
    check(
      p?.ain === id &&
        p.pin === pin &&
        p.uniquePropertyId === key &&
        clean(p.propertyAddress) === clean(row.propertyAddress) &&
        clean(p.propertyCityStateZip) === clean(row.city) + ', CO ' + row.postalCode,
      'Parcel or situs conflict',
    );
    return p;
  }
  const card = verify((await api('card', 'property/' + key)).propertyDetails);
  const address = site(card.propertyAddress, card.propertyCityStateZip);
  async function list(name, type = name, param = key) {
    const rows = (await api(name, type + '/' + param))[type + 'DetailsList'];
    check(Array.isArray(rows) && rows.every((x) => x.pin === pin), 'Detail PIN mismatch for ' + name);
    return rows;
  }
  const legal = await list('legal', 'legalDescription');
  check(legal.length > 0, 'No legal description');
  const result = { id, card, address, legal };
  result.values = await list('values', 'value');
  const year = (v) => Number(/^(\d{4}) payable \d{4}$/.exec(v.taxYear)?.[1]);
  check(result.values.length && result.values.every((v) => year(v) > 1900), 'Invalid assessment roll');
  for (const v of result.values) v.source = 'values';
  if (card.hasHistory) {
    const history = (await api('rolls', 'propertyHistory/' + key + '/0')).propertyHistoryDetails;
    check(
      history.ain === id && history.pin === pin && history.uniquePropertyId === key,
      'Assessment history mismatch',
    );
    for (const { value: y } of history.assessmentYears) {
      check(Number.isInteger(y), 'Invalid assessment year');
      if (result.values.some((v) => year(v) === y)) continue;
      const source = 'value' + y;
      const values = await list(source, 'valueHistory', key + '/' + y);
      check(
        values.every((v) => year(v) === y),
        'Assessment year mismatch',
      );
      for (const v of values) result.values.push({ ...v, source });
    }
  }
  // Authority names and combined levies are published by roll year. An
  // unpublished levy is shown as TBD, with zeroes in the detail rows.
  result.levies = [];
  const current = (await api('levies', 'authorityMillLevy/' + key)).authorityMillLevyDetailsList;
  for (const v of result.values) {
    const y = year(v);
    let source = 'levies',
      rates = current;
    if (!current.some((x) => x.taxYearText === v.taxYear)) {
      source = 'levy' + y;
      rates = (await api(source, 'authorityMillLevyHistory/' + key + '/' + y))
        .authorityMillLevyHistoryDetailsList;
    }
    for (const rate of rates.filter((x) => x.taxYearText === v.taxYear)) {
      const districts = rate.districtTaxYearDetailsList ?? rate.districtTaxYearHistoryDetailsList;
      const authorities = districts.flatMap(
        (x) =>
          x.authorityMillLevyAuthorityDetailsList ?? x.authorityMillLevyAuthorityHistoryDetailsList,
      );
      result.levies.push({ year: y, source, mills: rate.totalMillLevy, authorities });
    }
  }
  const treasurer = 'https://treasurerpropertysearch.jeffco.us/api/';
  const account = await api('account', 'property/' + key, treasurer);
  const tax = verify(account.propertyDetails);
  result.taxYear = tax.taxYear;
  check(Number.isInteger(tax.taxYear), 'No billed year');
  const charges = (await api('charges', 'taxChargeAndPayment/' + key, treasurer))
    .taxChargeAndPaymentDetails;
  result.bills = {
    [tax.taxYear]: {
      amount: charges.fullOriginalBill,
      mills: charges.totalMillLevy,
      source: 'charges',
    },
  };
  const allocation = (await api('allocation', 'taxAllocation/' + key, treasurer))
    .taxAllocationDetailsList;
  // General taxes and SID charges are billed separately.
  if (allocation?.length && !tax.exemptionExists && !charges.fullAbatement) {
    const total = allocation.reduce((sum, x) => sum + x.grossTax, 0);
    check(
      Math.abs(total - charges.fullOriginalBill - charges.fullSidBilled) < 0.02,
      'Tax allocation disagrees with bill',
    );
  }
  if (account.showHistory !== false) {
    const years = (await api('years', 'propertyHistory/' + key + '/0', treasurer))
      .propertyHistoryDetails;
    check(
      years.ain === id && years.pin === pin && years.uniquePropertyId === key,
      'Tax history mismatch',
    );
    for (const { value: y } of years.taxYears) {
      check(Number.isInteger(y) && y < tax.taxYear, 'Invalid bill year');
      const source = 'bill' + y;
      const item = await api(source, 'taxPaymentHistory/' + key + '/' + y, treasurer);
      if (item.baseTax != null) result.bills[y] = { amount: item.baseTax, source };
    }
  }
  return result;
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const capture = (name) => input.captures.captures.find((c) => c.name === name);
  const id = capture('index')?.request.multiValueQueryString?.ain?.[0];
  check(
    [input.captures.request_identifier, input.parcel?.parcel_identifier].every(
      (v) => v == null || v === id,
    ),
    'Wrong requested parcel',
  );
  const data = await collect(id, async (name, url) => {
    const req = capture(name)?.request;
    check(req?.url === url && req.method === 'GET', 'Unexpected source for ' + name);
    return JSON.parse(await readCapture(name));
  });
  const { address, card, legal } = data;
  let serial = 0;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++serial });
  const source = (k) => 'source_http_request_' + k.replace(/-/g, '_').toLowerCase();
  for (const { name, request } of input.captures.captures) {
    await writeJson(source(name), request);
    await link('source_http_request_has_source_document', source(name), input.capture_documents[name]);
  }
  async function emit(type, name, value, ...sources) {
    await writeJson(name, value);
    for (const k of new Set(sources)) await link(type + '_has_source_http_request', name, source(k));
    return name;
  }
  await emit('normalized_address', 'normalized_address', address, 'index', 'card');
  const subdivision = clean(card.subdivision).replace(/^\d+\s+/, '') || undefined;
  const description = legal
    .map((r) =>
      [
        ['Lot', r.lot],
        ['Block', r.block],
        ['Tract', r.tract],
        ['Section', r.section],
        ['Township', r.township],
        ['Range', r.range],
        ['Quarter', r.quarterSection],
      ]
        .filter(([, v]) => clean(v))
        .map((pair) => pair.join(' '))
        .join(', '),
    )
    .filter(Boolean)
    .join(' / ');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: [subdivision, description].filter(Boolean).join(', ') || null,
    subdivision,
  };
  if (/\bResidential\b/i.test(card.propertyClassDescription))
    property.property_usage_type = 'Residential';
  const propertySources = ['card', 'legal'];
  await emit('property', 'property', property, ...propertySources);
  await link('property_has_address', 'property', 'normalized_address');
  const location = {};
  for (const k of ['township', 'range', 'section', 'block', 'lot']) {
    const v = clean(legal[0][k]);
    location[k] = v && legal.every((r) => clean(r[k]) === v) ? v : null;
  }
  if (card.latitude > 39 && card.latitude < 41 && card.longitude < -104 && card.longitude > -107)
    Object.assign(location, { latitude: card.latitude, longitude: card.longitude });
  await emit('location', 'location', location, 'legal', 'card');
  await link('property_has_location', 'property', 'location');
  async function file(k, label) {
    const name = await emit(
      'file',
      'file_' + k,
      { name: label, original_url: capture(k).request.url },
      k,
    );
    await link('property_has_file', 'property', name);
    return name;
  }
  const annual = new Map();
  for (const v of data.values) {
    const y = Number(v.taxYear.slice(0, 4));
    check(!annual.has(y), 'Multiple assessment totals for one year');
    annual.set(y, {
      tax: {
        ...{
          tax_year: null,
          property_building_amount: null,
          monthly_tax_amount: null,
          period_end_date: null,
          period_start_date: null,
        },
        tax_year: y,
        property_land_amount: v.landActual,
        property_building_amount: v.improvementActual,
        property_market_value_amount: v.totalActual,
        property_assessed_value_amount: v.totalAssessed,
      },
      sources: [v.source],
    });
  }
  for (const { year, source, mills } of data.levies) {
    const row = annual.get(year);
    row.sources.push(source);
    if (/^\d+(?:\.\d+)?$/.test(mills)) row.tax.millage_rate = Number(mills);
  }

  for (const [year, bill] of Object.entries(data.bills)) {
    const y = Number(year);
    const row = annual.get(y) || {
      tax: {
        ...{
          tax_year: null,
          property_building_amount: null,
          monthly_tax_amount: null,
          period_end_date: null,
          period_start_date: null,
        },
        tax_year: y,
      },
      sources: [],
    };
    if (Number.isFinite(bill.amount)) row.tax.yearly_tax_amount = bill.amount;
    if (row.tax.millage_rate != null && bill.mills)
      check(Number(bill.mills) === row.tax.millage_rate, 'Treasurer and assessor levy conflict');
    if (/^\d+(?:\.\d+)?$/.test(bill.mills)) row.tax.millage_rate = Number(bill.mills);
    row.sources.push(bill.source);
    if (y === data.taxYear) row.sources.push('account');
    annual.set(y, row);
  }
  const files = new Map();
  // The allocation includes individual funds, not just taxing governments.
  // The treasurer is the collecting authority for the account.
  await emit(
    'tax_authority',
    'tax_authority',
    {
      authority_name: 'Jefferson County Treasurer',
      authority_category: 'County',
      authority_account_identifier: null,
    },
    'account',
    'allocation',
  );
  await link('property_has_tax_authority', 'property', 'tax_authority');

  for (const [y, { tax, sources }] of annual) {
    const name = await emit('tax', 'tax_' + y, tax, ...sources);
    await link('property_has_tax', 'property', name);
    for (const k of new Set(sources)) {
      if (!files.has(k))
        files.set(
          k,
          await file(
            k,
            'Jefferson County ' +
              (k.startsWith('value')
                ? 'valuation'
                : k.startsWith('lev')
                  ? 'mill levy'
                  : 'tax account') +
              ' records',
          ),
        );
      await link('tax_has_file', name, files.get(k));
    }
    if (y === data.taxYear) await link('tax_has_authority', name, 'tax_authority');
  }
}
