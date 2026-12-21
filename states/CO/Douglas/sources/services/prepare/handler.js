function clean(v) {
  return String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}
function present(v) {
  return (
    typeof v === 'string' &&
    !!clean(v) &&
    !/\b(?:UNASSIGNED|UNAVAILABLE|UNKNOWN|UNK|NO NAME|NOT APPLICABLE|UNDEFINED|UNDEVELOPED|NOT PROVIDED|TBD|UNDETERMINED|NONE|NULL|N\/?A|PENDING|VACANT|NOT ASSIGNED|NO ADDRESS|NOT AVAILABLE|NO SITUS|UNNAMED|PO BOX|PLACEHOLDER|REDACTED|WITHHELD)\b/.test(
      clean(v),
    )
  );
}
function normalized({ number, pre, name, suffix, post, unit, city, zip }) {
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !present(name) ||
    /\b(?:APT|UNIT|SUITE|STE|BLDG|P O BOX)\b/.test(name) ||
    !/[A-Z]/.test(name) ||
    !present(city) ||
    !/^[A-Z '-]+$/.test(city) ||
    typeof zip !== 'string' ||
    !/^8[01]\d{3}(?:\d{4})?$/.test(zip) ||
    (unit && (!present(unit) || !/^(?!0+$)[A-Z0-9-]+$/.test(unit)))
  )
    throw Error('Missing or invalid Colorado address');
  return {
    county_name: 'Douglas',
    country_code: 'US',
    state_code: 'CO',
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.length === 9 && !zip.endsWith('0000') ? zip.slice(5) : null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
  };
}
// Douglas County OpenData, All_Permits. OBJECTID can change when the table refreshes.
const endpoint =
  'https://services.arcgis.com/seTexOicoRXDvRsJ/arcgis/rest/services/OpenData/FeatureServer/3/query';
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const valid = (d) =>
  typeof d === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  day(Date.parse(d)) === d;
const numberOk = (v) =>
  typeof v === 'string' && /^[A-Z0-9]+(?:[-.][A-Z0-9]+)*$/.test(v) && /\d/.test(v);
function selection(date, number) {
  const tomorrow = day(Date.parse(date) + 86400000);
  return (
    "ISSUED_DATE >= DATE '" +
    date +
    "' AND ISSUED_DATE < DATE '" +
    tomorrow +
    "'" +
    (number ? " AND PERMIT_NUMBER = '" + number + "'" : '')
  );
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete Douglas permit query');
  return data.features.map((x) => x.attributes);
}
function identity(p) {
  if (
    !numberOk(p.PERMIT_NUMBER) ||
    !Number.isSafeInteger(p.ISSUED_DATE) ||
    p.ISSUED_DATE % 86400000 !== 0
  )
    throw Error('Invalid Douglas permit identity');
  return { request_identifier: p.PERMIT_NUMBER, issue_date: day(p.ISSUED_DATE) };
}
function validate(p) {
  const issued = p.ISSUED_DATE;
  for (const t of [p.APPLIED_DATE, p.COMPLETED_DATE])
    if (t != null && (!Number.isSafeInteger(t) || t % 86400000 !== 0))
      throw Error('Invalid permit date');
  if (
    (p.APPLIED_DATE != null && p.APPLIED_DATE > issued) ||
    (p.COMPLETED_DATE != null && p.COMPLETED_DATE < issued) ||
    (p.COMPLETED_DATE != null && p.STATUS_CURRENT !== 'COMP')
  )
    throw Error('Conflicting permit timeline');
  if (
    clean(p.JURISDICTION) !== 'DOUGLAS COUNTY' ||
    p.ORIGINAL_STATE !== 'CO' ||
    !present(p.ORIGINAL_ADDRESS_1) ||
    !present(p.ORIGINAL_CITY)
  )
    throw Error('Missing Douglas permit situs');
  const line = clean(p.ORIGINAL_ADDRESS_1);
  const m =
    /^([1-9]\d*[A-Z]?) (?:([NSEW]|[NS][EW]) )?([A-Z0-9 '-]+?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PKWY|PL|PT|RD|ST|TER|TRL|WAY|WALK|PASS|PLZ|RUN|PATH|CV|SQ|VW|TRCE)(?: ([NSEW]|[NS][EW]))?(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    );
  const second = clean(p.ORIGINAL_ADDRESS_2);
  const unit = second.match(/^(?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+)$/)?.[1];
  if (
    !m ||
    /\b(?:UNIT|BLDG|APT|STE|SUITE|LOT|P O BOX)\b/.test(m[3]) ||
    (second && !unit) ||
    (unit && m[6] && unit !== m[6])
  )
    throw Error('Ambiguous street or unit');
  return normalized({
    number: m[1],
    pre: m[2],
    name: m[3],
    suffix: m[4],
    post: m[5],
    unit: m[6] || unit,
    city: clean(p.ORIGINAL_CITY),
    zip: clean(p.ORIGINAL_ZIP).replace(/^(\d{5})-(\d{4})$/, '$1$2'),
  });
}
async function query(tools, where, fields) {
  const response = await tools.http.request({
    method: 'GET',
    url: endpoint,
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
    },
  });
  if (response.status !== 200) throw Error('Douglas permit HTTP ' + response.status);
  return { response, permits: rows(response.json()) };
}
export async function list({ from, to, tools, params = {} }) {
  if (!valid(from) || !valid(to) || from > to || Object.keys(params).length)
    throw Error('Expected only an inclusive issue date range');
  const result = [],
    seen = new Set();
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += 86400000) {
    const date = day(ms);
    const { permits } = await query(tools, selection(date), 'PERMIT_NUMBER,ISSUED_DATE');
    for (const p of permits) {
      const row = identity(p);
      if (row.issue_date !== date || seen.has(row.request_identifier))
        throw Error('Duplicate or out-of-range permit number');
      seen.add(row.request_identifier);
      result.push(row);
    }
  }
  return result;
}
export async function fetch({ input, tools, params = {} }) {
  if (
    !input ||
    Object.keys(input).sort().join() !== 'issue_date,request_identifier' ||
    !numberOk(input.request_identifier) ||
    !valid(input.issue_date) ||
    Object.keys(params).length
  )
    throw Error('Expected unchanged permit list row');
  const { response, permits } = await query(
    tools,
    selection(input.issue_date, input.request_identifier),
    '*',
  );
  if (permits.length !== 1) throw Error('Missing or duplicate permit');
  const p = permits[0],
    row = identity(p);
  if (row.request_identifier !== input.request_identifier || row.issue_date !== input.issue_date)
    throw Error('Permit differs from listed row');
  validate(p);
  await tools.capture.save('permit', response);
}
