const service = 'https://treasurerpropertysearch.jeffco.us/api/';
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
  const missing =
    /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|PENDING|NO NAME|NO NUMBER|UNNAMED|TBD|UNDETERMINED|VACANT|UNINCORPORATED|UNADDRESSED|NOT AVAILABLE|NO (?:SITUS|ADDRESS|STREET)|N\/?A)\b/;
  check(
    !/^0+[A-Z]?$/.test(number) &&
      !missing.test(tokens.join(' ')) &&
      !missing.test(locality[1]) &&
      !/^(00000|99999)$/.test(locality[3]) &&
      (!county || locality[2] === 'CO'),
    'Missing or placeholder situs',
  );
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
      tokens.every((t) => /^[A-Z0-9'-]+$/.test(t)) &&
      /[A-Z]/.test(tokens.join(' ')) &&
      (unitAt < 0 || (/^[A-Z\d-]+$/.test(unit) && !missing.test(unit))) &&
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

// The seed's GIS PIN is called AIN by the treasurer. The latter's numeric PIN
// and opaque public property key must agree on all subsequent requests.
async function collect(id, read) {
  check(
    typeof id === 'string' && /^\d{2}-\d{3}-\d{2}-\d{3}$/.test(id),
    'Expected a Jefferson parcel ID string',
  );
  const lookup = await read('index', service + 'ain', { ain: [id] });
  const row = lookup.items?.[0];
  check(
    lookup.success === true &&
      lookup.responseStatus === 200 &&
      lookup.uri === 'api/ain?ain=' + id &&
      lookup.totalCount === 1 &&
      lookup.filteredCount === 1 &&
      lookup.items.length === 1 &&
      row?.ain === id &&
      typeof row.pin === 'string' &&
      typeof row.uniquePropertyId === 'string' &&
      /^\d+$/.test(row.pin) &&
      /^[\w-]+$/.test(row.uniquePropertyId),
    'Ambiguous or missing parcel match',
  );
  const { pin, uniquePropertyId: key } = row;
  function verifyKeys(obj) {
    if (!obj || typeof obj !== 'object') return;
    check(
      (obj.uniquePropertyId == null || obj.uniquePropertyId === key) &&
        (obj.pin == null || obj.pin === pin) &&
        (obj.ain == null || obj.ain === id),
      'Conflicting parcel identifier',
    );
    for (const child of Object.values(obj)) verifyKeys(child);
  }
  async function api(name, path) {
    const data = await read(name, service + path);
    verifyKeys(data);
    check(data.success === true && data.responseStatus === 200, 'Invalid response for ' + name);
    return data;
  }
  function verify(p) {
    check(
      p?.ain === id &&
        p.pin === pin &&
        p.uniquePropertyId === key &&
        typeof p.propertyAddress === 'string' &&
        typeof row.city === 'string' &&
        clean(row.city) &&
        typeof row.postalCode === 'string' &&
        /^\d{5}(-\d{4})?$/.test(row.postalCode) &&
        (p.city == null || clean(p.city) === clean(row.city)) &&
        (p.postalCode == null || p.postalCode === row.postalCode) &&
        p.addressNumber === parseInt(clean(p.propertyAddress), 10) &&
        clean(p.propertyAddress) === clean(row.propertyAddress) &&
        clean(p.propertyCityStateZip) === clean(row.city) + ', CO ' + row.postalCode,
      'Parcel or situs conflict',
    );
    return p;
  }
  const account = await api('card', 'property/' + key);
  const card = verify(account.propertyDetails);
  const address = site(card.propertyAddress, card.propertyCityStateZip);
  function verifyHistory(h) {
    check(
      h?.ain === id &&
        h.pin === pin &&
        h.uniquePropertyId === key &&
        clean(h.propertyAddress) === clean(card.propertyAddress) &&
        clean(h.propertyCityStateZip).replace(/-\d{4}$/, '') ===
          clean(card.propertyCityStateZip).replace(/-\d{4}$/, ''),
      'History property conflict',
    );
  }
  const current = card.taxYear;
  check(Number.isInteger(current) && current >= 1900, 'No billed year');
  const charges = (await api('charges', 'taxChargeAndPayment/' + key)).taxChargeAndPaymentDetails;
  check(
    Number.isFinite(charges?.fullOriginalBill) &&
      charges.fullOriginalBill >= 0 &&
      charges.tagShortDescription === row.tagShortDescription,
    'Invalid tax bill or district',
  );
  const allocation = (await api('allocation', 'taxAllocation/' + key)).taxAllocationDetailsList;
  check(Array.isArray(allocation), 'Missing tax allocation');
  if (allocation.length && !card.exemptionExists && !charges.fullAbatement) {
    const total = allocation.reduce((sum, x) => sum + x.grossTax, 0);
    check(
      Math.abs(total - charges.fullOriginalBill - charges.fullSidBilled) < 0.02,
      'Tax allocation disagrees with bill',
    );
  }
  const bills = [];
  const statements = new Set();
  async function addBill(year, amount, payments, source) {
    check(Number.isFinite(amount) && amount >= 0, 'Missing original tax');
    const statement = payments.taxChargeSummaryByYearId;
    check(
      payments.showTaxStatementLink === true &&
        Number.isSafeInteger(statement) &&
        statement > 0 &&
        !statements.has(statement),
      'Missing or duplicate statement',
    );
    statements.add(statement);
    const name = 'statement' + year;
    const pdf = await read(
      name,
      service + 'taxStatement/getTaxStatementPdf/' + statement,
      undefined,
      true,
    );
    bills.push({ year, amount, name, pdf, source });
  }
  const payments = await api('payments', 'taxPayment/' + key);
  await addBill(current, charges.fullOriginalBill, payments, 'payments');
  if (account.showHistory !== false) {
    const history = (await api('years', 'propertyHistory/' + key + '/0')).propertyHistoryDetails;
    verifyHistory(history);
    const seen = new Set();
    for (const { value: y, name } of history.taxYears) {
      check(
        Number.isInteger(y) && y >= 1900 && y < current && !seen.has(y) && name === String(y),
        'Invalid historical billing year',
      );
      seen.add(y);
      const source = 'bill' + y;
      const item = await api(source, 'taxPaymentHistory/' + key + '/' + y);
      await addBill(y, item.baseTax, item, source);
    }
  }
  return { card, address, bills, charges };
}
async function acquireParcel({ input, tools, params = {} }) {
  check(!Object.keys(params).length, 'No extra parameters accepted');
  check(
    input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      Object.keys(input).length === 1 &&
      Object.prototype.hasOwnProperty.call(input, 'parcel_id'),
    'Expected only parcel_id',
  );
  const id = input.parcel_id;
  await collect(id, async (name, url, query, pdf) => {
    const response = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: query || {},
    });
    check(response.status === 200, name + ' HTTP ' + response.status);
    const data = pdf ? response.body : response.json();
    if (pdf)
      check(
        data.length > 5 && data[0] === 37 && data[1] === 80 && data[2] === 68 && data[3] === 70,
        'Expected tax statement PDF',
      );
    await tools.capture.save(name, response);
    return data;
  });
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
