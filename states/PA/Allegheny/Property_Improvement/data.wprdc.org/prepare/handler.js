const endpoint = 'https://data.wprdc.org/api/3/action/datastore_search'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (x) => clean(x).toUpperCase()
const pin = (id) => typeof id === 'string' && /^\d{4}[A-Z]\d{5}[A-Z0-9]{6}$/.test(id)
const missing =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|VACANT|NOT AVAILABLE|NONE|NULL|N\/A|NO ADDRESS|UNDETERMINED|MISSING|TBA|PENDING|NOT APPLICABLE|NO SITUS|NOT ASSIGNED|NO NAME|WITHHELD|UNAVAILABLE|REDACTED|TBD|NA|NOT PROVIDED|UNDEFINED|UNDEVELOPED)\b/
function check(ok, message) {
  if (!ok) throw Error(message)
}
function date(s) {
  check(
    typeof s === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(s) &&
      s >= '1700-01-01' &&
      s !== '1899-12-30' &&
      s !== '1900-01-01' &&
      s < '2100-01-01' &&
      Number.isFinite(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s,
    'Invalid date',
  )
  return s
}
function query(filters, limit) {
  return { resource_id: [resource], filters: [JSON.stringify(filters)], limit: [String(limit)] }
}
function select(data, q) {
  const r = data.result,
    f = JSON.parse(q.filters[0])
  check(
    data.success === true &&
      !data.error &&
      r?.resource_id === resource &&
      Array.isArray(r.records) &&
      r.total === r.records.length &&
      r.total <= Number(q.limit[0]) &&
      Object.keys(r.filters).length === Object.keys(f).length &&
      Object.keys(f).every((k) => JSON.stringify(f[k]) === JSON.stringify(r.filters[k])),
    'Wrong resource, query or incomplete response',
  )
  return r.records
}
function address(num, street, unit, city, state, zip, municipality) {
  const words = street.split(' ')
  const pre = words.length >= 3 && /^(N|S|E|W|NE|SE|NW|SW)$/.test(words[0]) ? words.shift() : null
  const end = words.pop()
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      LANE: 'Ln',
      BOULEVARD: 'Blvd',
      COURT: 'Ct',
      TERRACE: 'Ter',
      CIRCLE: 'Cir',
      PLACE: 'Pl',
      TRAIL: 'Trl',
    }[end] ||
    'St Ave Rd Dr Ct Blvd Way Cir Hwy Pl Ln Ter Pkwy Trl Sq Aly Path Run Loop Ext Xing Pt Vw Walk Grv Byp Hts Pass Cv Trce Row Plz Pike Park'
      .split(' ')
      .find((v) => v.toUpperCase() === end)
  const name = words.join(' ')
  check(
    /^[1-9]\d*(?:[A-Z]| 1\/2)?$/.test(num) &&
      suffix &&
      /^[A-Z0-9 '\-]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|SUITE|STE|BLDG|AND|BOX|ADDRESS)\b|\b(?:ST|DR|RD|AVE|LN|BLVD) \d+/.test(name) &&
      !missing.test(street),
    'Invalid or ambiguous street',
  )
  check(
    /^[A-Z][A-Z '\-]*$/.test(city) && !missing.test(city) && state === 'PA' && /^1[56]\d{3}$/.test(zip),
    'Invalid property city, state or ZIP',
  )
  check(
    !unit || (/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) && !missing.test(unit) && !/^0+$/.test(unit)),
    'Invalid property unit',
  )
  const site = {
    country_code: 'US',
    state_code: state,
    county_name: 'Allegheny',
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    street_number: num,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: null,
    street_suffix_type: suffix,
    unit_identifier: unit || null,
    route_number: null,
  }
  if (municipality && !missing.test(municipality))
    site.municipality_name = municipality.replace(/^\d+(?:TH|ND|ST|RD) WARD - /, '')
  return site
}

const resource = 'f4d1177a-f597-4c32-8cbf-7885f56253f6'
const permitTypes = {
  BUILDING: 'GeneralBuilding',
  'BUILDING & DEVELOPMENT APPLICATION': 'GeneralBuilding',
  ELECTRICAL: 'Electrical',
  MECHANICAL: 'MechanicalHVAC',
  'FIRE ALARM PERMIT': 'FireProtectionSystem',
  'SUPPRESSION SYSTEM PERMIT': 'FireProtectionSystem',
  'DEMOLITION PERMIT': 'Demolition',
  'LAND OPERATIONS PERMIT': 'SiteDevelopment',
}
function key(row) {
  check(
    typeof row?.permit_id === 'string' && /^[A-Z]{2,6}-\d{4}-\d{4,8}$/.test(row.permit_id),
    'Invalid permit ID',
  )
  return { permit_number: row.permit_id, issued: date(row.issue_date) }
}
const issueQuery = (k) => query({ permit_id: k.permit_number, issue_date: k.issued }, 2)
function propertyAddress(row) {
  const match =
    /^([1-9]\d*[A-Z]?(?: 1\/2)?) (.+?)(?: (?:#|APT |UNIT |STE |SUITE )([A-Z0-9-]+))?, ([A-Z '\-]+), (?:PA )?(\d{5})-?$/.exec(
      upper(row.address),
    )
  check(
    match && (!clean(row.zip_code) || match[5] === clean(row.zip_code)),
    'Missing or conflicting permit site',
  )
  return address(match[1], match[2], match[3], match[4], 'PA', match[5])
}
function permit(data, k) {
  const rows = select(data, issueQuery(k)),
    r = rows[0]
  check(
    rows.length === 1 &&
      key(r).permit_number === k.permit_number &&
      r.issue_date === k.issued &&
      pin(r.parcel_num) &&
      Object.hasOwn(permitTypes, upper(r.permit_type)),
    'Missing, ambiguous or conflicting permit',
  )
  propertyAddress(r)
  return r
}

async function request(tools, q) {
  const response = await tools.http.request({ url: endpoint, method: 'GET', multiValueQueryString: q })
  check(response.status === 200, 'PLI service HTTP ' + response.status)
  return response
}
export async function list({ from, to, params, tools }) {
  check(
    !Object.keys(params ?? {}).length && date(from) <= date(to),
    'Only an ordered issue date range is accepted',
  )
  const days = []
  for (let d = from; d <= to; d = new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10)) days.push(d)
  check(days.length <= 31, 'Use at most one month per PLI query')
  const q = query({ issue_date: days.length === 1 ? from : days }, 5000)
  q.fields = ['permit_id,issue_date,permit_type']
  q.sort = ['issue_date asc,permit_id asc']
  const rows = select((await request(tools, q)).json(), q)
  check(
    rows.every((r) => days.includes(r.issue_date)),
    'Out of range PLI record',
  )
  const keys = rows.filter((r) => Object.hasOwn(permitTypes, upper(r.permit_type))).map(key)
  check(new Set(keys.map((k) => k.permit_number)).size === keys.length, 'Duplicate PLI identifiers')
  return keys
}
export async function fetch({ input, params, tools }) {
  check(
    input && !Object.keys(params ?? {}).length && Object.keys(input).sort().join() === 'issued,permit_number',
    'Expected an unchanged PLI list row',
  )
  const k = key({ permit_id: input.permit_number, issue_date: input.issued })
  const response = await request(tools, issueQuery(k))
  permit(response.json(), k)
  await tools.capture.save('permit', response)
}
