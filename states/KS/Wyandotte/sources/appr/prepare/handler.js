const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|WITHHELD|CONFIDENTIAL|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'KS') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:KS |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw Error('Missing, conflicting or unsupported address');
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:KS |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function site(raw) {
  const match = /^([^,]+), ([A-Z ]+), KS (66\d{3}(?:-\d{4})?)$/.exec(
    clean(raw),
  );
  if (
    !match ||
    !['KANSAS CITY', 'BONNER SPRINGS', 'EDWARDSVILLE', 'LAKE QUIVIRA'].includes(
      match[2],
    ) ||
    !/^(?:6610[1-69]|6611[12]|66012|66217)(?:-\d{4})?$/.test(match[3])
  )
    throw Error('Missing or conflicting Wyandotte situs locality');
  const unit = /(?: |, )(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/;
  const words = match[1].replace(unit, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit.exec(match[1])?.[1] || '',
      match[2],
      match[3],
    ),
    county_name: 'Wyandotte',
  };
}
const origin = 'https://appr.wycokck.org/';
const search = origin + 'Proxy/Search/Properties/advancedsearch';
const detail = origin + 'Property-Detail/PropertyQuickRefID/';
const roll = 2026;
const body = (id) =>
  'pn=1&ParcelID=' +
  id +
  '&ty=' +
  roll +
  '&pvty=' +
  roll +
  '&pt=RP&st=0&so=0&pStatus=Active';
function record(data, id) {
  const a = data.ResultList?.[0];
  // Active search may return one row for each owner of the same real property.
  // Require identical property facts and a distinct party for each row.
  const rows = data.ResultList;
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length !== data.RecordCount ||
    new Set(rows.map((r) => r.PartyQuickRefID)).size !== rows.length
  )
    throw Error('Missing or duplicate search results');
  const same = rows.every(
    (r) =>
      Object.keys(r).length === Object.keys(a).length &&
      Object.keys(a).every(
        (key) =>
          [
            'PartyQuickRefID',
            'OwnerQuickRefID',
            'OwnerName',
            'OwnerFullAddress',
          ].includes(key) || a[key] === r[key],
      ),
  );
  if (
    !same ||
    !/^\d{6}$/.test(id) ||
    data.HasMoreData !== false ||
    a.ParcelID !== id ||
    a.LegacyID !== id ||
    a.TaxYear !== roll ||
    a.PropertyValueTaxYear !== roll ||
    a.PropertyType !== 'Real' ||
    !/^R[1-9]\d*$/.test(a.PropertyQuickRefID) ||
    !/^105-[0-9.-]+$/.test(a.PropertyNumber) ||
    !a.LegalDescription ||
    !a.SitusAddress
  )
    throw Error(
      'Expected one active Wyandotte real property with matching parcel number and situs',
    );
  site(a.SitusAddress);
  return a;
}
function verify($, a) {
  const field = (name) => clean($('[id$="_td' + name + '"]').text());
  const primary = $('[id$="_tblAllAddressesData"] tr').not('.table-headers');
  if (
    field('PropertyID') !== a.PropertyQuickRefID ||
    field('ParcelID') !== a.ParcelID ||
    field('GIMapNumber') !== a.ParcelID ||
    field('GIPropertyID') !== a.PropertyNumber ||
    field('GITitle') !== roll + ' GENERAL INFORMATION' ||
    field('PropertyAddress') !== clean(a.SitusAddress) ||
    primary.length !== 1 ||
    clean(primary.children().first().text()) !== 'PRIMARY ADDRESS' ||
    clean(primary.children().last().text()) !== clean(a.SitusAddress) ||
    field('GILegalDescription') !== clean(a.LegalDescription)
  )
    throw Error(
      'Conflicting appraisal record, legal description or primary address',
    );
  return field;
}
const report = origin + 'Proxy/properties/AppraisalCard';
const download = origin + 'Proxy/documents/pdf/';
function cardRequest(text, a) {
  const value = (k) => new RegExp('\\b' + k + ': "([^"]+)"').exec(text)?.[1];
  const form = value('AppraisalCardFormat');
  if (
    !/^\d+$/.test(value('PropertyPropertyNumber')) ||
    value('PropertyQuickRefID') !== a.PropertyQuickRefID ||
    value('PropertyPropertyID') !== a.PropertyNumber ||
    value('propertyValueTaxYear') !== String(roll) ||
    value('CanViewAppraisalCard') !== 'True' ||
    !/^\d+$/.test(form)
  )
    throw Error('Missing linked property record card');
  return (
    'PropertyID=' +
    value('PropertyPropertyNumber') +
    '&TaxYear=' +
    roll +
    '&ReportFormatID=' +
    form
  );
}
function cardUrl(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{10,110}\.pdf$/i.test(name))
    throw Error('Invalid public appraisal PDF name');
  return download + name + '/';
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (
    typeof id !== 'string' ||
    !/^\d{6}$/.test(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only a six digit Wyandotte parcel_id string');
  const post = (url, body) => ({
    method: 'POST',
    url,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const get = async (spec) => {
    const r = await tools.http.request(spec);
    if (r.status !== 200) throw Error('Wyandotte HTTP ' + r.status);
    if (
      r.type !== 'application/pdf' &&
      /sessionid|verificationtoken|password|api[_-]?key|[?&]key=|access_token|set-cookie|bearer |auth_token/i.test(
        r.text(),
      )
    )
      throw Error('Unsafe response metadata');
    return r;
  };
  const found = await get(post(search, body(id)));
  const a = record(found.json(), id);
  const page = await get({ method: 'GET', url: detail + a.PropertyQuickRefID });
  verify(tools.cheerio.load(page.text()), a);
  await tools.capture.save('search', found);
  await tools.capture.save('detail', page);
  const ticket = await get(post(report, cardRequest(page.text(), a)));
  const pdf = await get({ method: 'GET', url: cardUrl(ticket.json()) });
  if (
    pdf.type !== 'application/pdf' ||
    pdf.body.subarray(0, 5).toString() !== '%PDF-'
  )
    throw Error('Missing appraisal PDF');
  await tools.capture.save('report', ticket);
  await tools.capture.save('card', pdf);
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
