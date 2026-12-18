// City of Saint Paul, Approved Building Permits. Include the publisher's disclaimer with redistribution.
const url =
  'https://services1.arcgis.com/9meaaHE3uiba0zr8/arcgis/rest/services/Approved_Building_Permits/FeatureServer/0/query';
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
// City item 85d285812604427c9270ea44842081d0 describes Central time exported as UTC.
// For this post-2014 archive, DST starts on March's second Sunday and ends on November's first.
function midnight(date) {
  if (
    typeof date !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(date) ||
    date < '2015-01-01' ||
    !Number.isFinite(Date.parse(date)) ||
    day(Date.parse(date)) !== date
  )
    throw Error('Expected a calendar date from 2015 onward');
  const base = Date.parse(date);
  const sunday = (month, start) => {
    const first = Date.UTC(Number(date.slice(0, 4)), month, start);
    return first + ((7 - new Date(first).getUTCDay()) % 7) * 86400000;
  };
  return base + (base > sunday(2, 8) && base <= sunday(10, 1) ? 5 : 6) * 3600000;
}
function localDay(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) throw Error('Missing permit date');
  return day(ms < midnight(day(ms)) ? ms - 86400000 : ms);
}
function dates(from, to) {
  const start = midnight(from);
  midnight(to);
  if (from > to) throw Error('Reversed dates');
  const end = midnight(day(Date.parse(to) + 86400000));
  const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  return "ISSUEDATE >= TIMESTAMP '" + stamp(start) + "' AND ISSUEDATE < TIMESTAMP '" + stamp(end) + "'";
}
function where(row) {
  if (
    !row ||
    Array.isArray(row) ||
    Object.keys(row).sort().join() !== 'issued,object_id,parcel_id,permit_number' ||
    typeof row.object_id !== 'string' ||
    !/^\d{1,10}$/.test(row.object_id) ||
    typeof row.permit_number !== 'string' ||
    !/^\d{2}-\d{6}$/.test(row.permit_number) ||
    !(
      row.parcel_id === null ||
      (typeof row.parcel_id === 'string' && /^(?!0{12})\d{12}$/.test(row.parcel_id))
    )
  )
    throw Error('Unchanged Saint Paul permit list row required');
  return (
    'OBJECTID=' +
    row.object_id +
    " AND PERMITNUMBER='" +
    row.permit_number +
    "' AND PIN " +
    (row.parcel_id === null ? 'IS NULL' : "='" + row.parcel_id + "'") +
    ' AND ' +
    dates(row.issued, row.issued)
  );
}
function identify(a) {
  if (!Number.isSafeInteger(a.OBJECTID) || a.OBJECTID < 1) throw Error('Missing permit object ID');
  const row = {
    issued: localDay(a.ISSUEDATE),
    object_id: String(a.OBJECTID),
    permit_number: a.PERMITNUMBER,
    parcel_id: a.PIN,
  };
  where(row);
  return row;
}
function query(filter, fields) {
  return {
    where: [filter],
    outFields: [fields],
    returnGeometry: ['false'],
    orderByFields: ['OBJECTID ASC'],
    f: ['json'],
  };
}
function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit query, shorten date range');
  return data.features.map((x) => x.attributes);
}
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const upper = (v) => clean(v).toUpperCase();
const placeholder =
  /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|TBD|UNNAMED|UNAVAILABLE|VARIOUS|MULTIPLE|UNADDRESSED|VACANT|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO VALUE|N A|NA|UNK|PENDING|TBA|BOX|LOT|TRACT)\b/;
const suffixes = {
  AVENUE: 'Ave',
  STREET: 'St',
  LANE: 'Ln',
  CIRCLE: 'Cir',
  DRIVE: 'Dr',
  ROAD: 'Rd',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  HIGHWAY: 'Hwy',
  TRAIL: 'Trl',
  PLACE: 'Pl',
  PARKWAY: 'Pkwy',
  WAY: 'Way',
  TERRACE: 'Ter',
  PATH: 'Path',
  COVE: 'Cv',
  RUN: 'Run',
  MANOR: 'Mnr',
  EXTENSION: 'Ext',
  CREST: 'Crst',
  JUNCTION: 'Jct',
  PASS: 'Pass',
  CROSSING: 'Xing',
  SQUARE: 'Sq',
  POINT: 'Pt',
  RIDGE: 'Rdg',
  LOOP: 'Loop',
  CURVE: 'Curv',
  GROVE: 'Grv',
  PARK: 'Park',
  PLAZA: 'Plz',
  WALK: 'Walk',
  BEND: 'Bnd',
  VIEW: 'Vw',
  HOLLOW: 'Holw',
  HEIGHTS: 'Hts',
  VALLEY: 'Vly',
};
function suffix(v) {
  const key = upper(v);
  if (!key) return null;
  const value = suffixes[key] || Object.values(suffixes).find((x) => x.toUpperCase() === key);
  if (!value) throw Error('Unrecognized street type');
  return value;
}
function site(raw) {
  const s = upper(raw).replace(/\./g, '');
  const m = /^([1-9]\d*) (.+?)(?: (?:UNIT |APT |STE |SUITE |# *)([A-Z0-9-]+))?$/.exec(s);
  if (!m || placeholder.test(s) || /^0+$/.test(m[3]))
    throw Error('Missing or placeholder permit address');
  const words = m[2].split(' ');
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const post = dir.test(words.at(-1)) ? words.pop() : null;
  const kind = suffix(words.pop());
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null;
  const name = words.join(' ');
  if (
    !kind ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|STE|UNIT|SUITE|APARTMENT|BLDG|AND|N|S|E|W|NE|NW|SE|SW|\d+)\b/.test(name)
  )
    throw Error('Ambiguous street or unit');
  return {
    country_code: 'US',
    county_name: 'Ramsey',
    state_code: 'MN',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: kind,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
  };
}
async function get(tools, filter, fields) {
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(filter, fields),
  });
  if (response.status !== 200) throw Error('Saint Paul permits HTTP ' + response.status);
  return { response, rows: records(response.json()) };
}
export async function list({ from, to, tools, params }) {
  if (Object.keys(params || {}).length) throw Error('Issue dates only');
  const { rows } = await get(tools, dates(from, to), 'OBJECTID,ISSUEDATE,PERMITNUMBER,PIN');
  const found = rows.map(identify);
  if (
    found.some((r) => r.issued < from || r.issued > to) ||
    new Set(found.map((r) => r.object_id)).size !== found.length
  )
    throw Error('Duplicate or out-of-range permit');
  return found;
}
export async function fetch({ tools, input, params }) {
  if (Object.keys(params || {}).length) throw Error('Unchanged permit list row only');
  const filter = where(input);
  const { response, rows } = await get(tools, filter, '*');
  if (rows.length !== 1 || where(identify(rows[0])) !== filter)
    throw Error('Missing, duplicate or conflicting permit');
  site(rows[0].ADDRESS);
  await tools.capture.save('permit', response);
}
