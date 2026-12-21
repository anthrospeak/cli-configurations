const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const validPin = (id) => typeof id === 'string' && /^(?!0{15})\d{15}$/.test(id)
const missing =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|NONE|NULL|NA|TBD|VACANT|UNNAMED|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|PO BOX|P O BOX)\b/
const suffixes =
  'Rd St Ln Ct Hl Pl Cir Ave Dr Hwy Trl Blvd Pkwy Ter Way Run Path Loop Walk Hls Xing Rdg Aly Sq Pt Ext Cv Crk Mt Mtn Bnd Hts Vw Grv Plz Knl Mdw Trce Br Gln Spgs Lk Frk Park Ldg Vly'.split(
    ' ',
  )
function address(street, city, zip, unit) {
  const line = clean(street)
  const match = /^(.+?) (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const secondary = clean(unit).replace(/^#/, '')
  const u = match?.[2] || secondary
  const words = (match?.[1] || line).split(' ')
  const number = words.shift()
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words[words.length - 1]) ? words.pop() : null
  const end = words.pop()
  const suffix = suffixes.find((x) => clean(x) === end)
  const name = words.join(' ')
  if (
    !/^(?!0+[A-Z]?$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    missing.test(line) ||
    /\b(?:UNIT|STE|APT|SUITE|AND|OR)\b/.test(name) ||
    (secondary && secondary !== u) ||
    (u && (!/^(?!0+$)[A-Z0-9-]+$/.test(u) || missing.test(u))) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(clean(city)) || missing.test(clean(city)) || clean(city) === 'BUNCOMBE')) ||
    (zip && !/^28\d{3}(?:-?\d{4})?$/.test(String(zip)))
  )
    throw Error('Incomplete or conflicting Buncombe situs')
  const plus = String(zip || '')
    .replace('-', '')
    .slice(5)
  return {
    country_code: 'US',
    county_name: 'Buncombe',
    state_code: 'NC',
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: u || null,
    route_number: null,
    city_name: clean(city) || null,
    postal_code: zip ? String(zip).slice(0, 5) : null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
// Buncombe County Comprehensive Plan, Phase 2. This historical layer is not a live permit feed.
const endpoint =
  'https://services6.arcgis.com/VLA0ImJ33zhtGEaP/arcgis/rest/services/Consultant_Data_Phase_2/FeatureServer/15/query'
function day(value) {
  if (
    typeof value !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    !new Date(value).toISOString().startsWith(value)
  )
    throw Error('Invalid permit day')
  return value
}
function calendar(value) {
  if (!Number.isSafeInteger(value)) throw Error('Invalid permit timestamp')
  return day(new Date(value).toISOString().slice(0, 10))
}
function identity(a) {
  if (!Number.isSafeInteger(a.OBJECTID) || a.OBJECTID < 1 || !/^BLD\d{4}-\d+$/.test(a.permit_number))
    throw Error('Invalid permit identity')
  return {
    request_identifier: a.permit_number,
    object_id: String(a.OBJECTID),
    issue_date: calendar(a.issue_date),
  }
}
function filter(row) {
  if (
    typeof row.request_identifier !== 'string' ||
    !/^BLD\d{4}-\d+$/.test(row.request_identifier) ||
    typeof row.object_id !== 'string' ||
    !/^\d+$/.test(row.object_id)
  )
    throw Error('Invalid permit selector')
  day(row.issue_date)
  return "permit_number='" + row.request_identifier + "'"
}
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete Buncombe permit response')
  return data.features.map((x) => x.attributes)
}
function detail(data, row) {
  const items = features(data)
  if (items.length !== 1) throw Error('Missing or duplicate permit')
  const a = items[0],
    found = identity(a)
  if (
    Object.keys(found).some((k) => found[k] !== row[k]) ||
    clean(a.exclude) ||
    !validPin(a.parcel_15) ||
    !/^\d{14,15}$/.test(a.parcel_number) ||
    String(a.parcel_number).padStart(15, '0') !== a.parcel_15 ||
    !clean(a.city) ||
    !a.zip ||
    !clean(a.permit_type)
  )
    throw Error('Conflicting permit or parcel')
  const site = address(a.situs_address, a.city, a.zip)
  const received = a.received_date == null ? null : calendar(a.received_date)
  if (received && received > row.issue_date) throw Error('Conflicting permit dates')
  return { a, site, received }
}
async function query(tools, where, fields) {
  const r = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (r.status !== 200) throw Error('Permit HTTP ' + r.status)
  return r
}
export async function list({ from, to, tools, params }) {
  if (Object.keys(params || {}).length || day(from) > day(to)) throw Error('Expected issue dates only')
  const rows = [],
    seen = new Set()
  for (let d = from; d <= to; ) {
    const end = calendar(Date.parse(d) + 86400000)
    const clause = "issue_date >= DATE '" + d + "' AND issue_date < DATE '" + end + "'"
    const response = await query(tools, clause, 'OBJECTID,permit_number,issue_date')
    for (const a of features(response.json())) {
      const row = identity(a)
      if (row.issue_date !== d || seen.has(row.object_id)) throw Error('Ambiguous daily permit list')
      seen.add(row.object_id)
      rows.push(row)
    }
    d = end
  }
  return rows
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join() !== 'issue_date,object_id,request_identifier'
  )
    throw Error('Expected only an unchanged daily permit row')
  const response = await query(tools, filter(input), '*')
  detail(response.json(), input)
  await tools.capture.save('permit-' + input.object_id + '-' + input.issue_date, response)
}
