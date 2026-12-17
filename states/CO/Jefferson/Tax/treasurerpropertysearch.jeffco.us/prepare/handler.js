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
export async function fetch({ input, tools }) {
  const ids = [
    input.parcel_id,
    input.parcel?.parcel_identifier,
    input.source_identifier,
    input.request_identifier,
  ].filter((v) => v != null);
  const id = ids[0];
  check(
    ids.every((v) => v === id) && (!input.county || /^Jefferson( County)?$/i.test(input.county)),
    'Conflicting parcel input',
  );
  await collect(id, async (name, url, query) => {
    const response = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: query || {},
    });
    check(response.status === 200, name + ' HTTP ' + response.status);
    const data = response.json();
    await tools.capture.save(name, response);
    return data;
  });
}
