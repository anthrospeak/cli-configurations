const layer = 'https://ca.dep.state.fl.us/arcgis/rest/services/OpenData/ERP/MapServer/1/query'
const places = {
  MACCLENNY: '32063',
  SANDERSON: '32087',
  'GLEN ST MARY': '32040',
  'GLEN ST. MARY': '32040',
  'GLEN SAINT MARY': '32040',
  OLUSTEE: '32072',
}
const day = (ms) => {
  if (!Number.isSafeInteger(ms) || ms < Date.UTC(2007, 0, 1))
    throw Error('Missing or invalid DEP action date')
  return new Date(ms).toISOString().slice(0, 10)
}
function valid(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    day(Date.parse(s)) === s
  )
}
// Layer 1 is DEP's issued permit layer. Effective dates for general permits
// are agency actions. They are not independently labeled issuance days.
function range(from, to) {
  if (!valid(from) || !valid(to) || from > to) throw Error('Expected inclusive agency action dates')
  const area = Object.entries(places)
    .map(([city, zip]) => "(CITY='" + city + "' AND ZIP5='" + zip + "')")
    .join(' OR ')
  return (
    "DISTRICT='NED' AND STATE='FL' AND PERMIT_STATUS='Issued' AND AGENCY_ACTION IN ('Issued','Effective') AND (" +
    area +
    ") AND AGENCY_ACTION_DATE >= DATE '" +
    from +
    "' AND AGENCY_ACTION_DATE < DATE '" +
    day(Date.parse(to) + 86400000) +
    "'"
  )
}
function selector(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'action_date,object_id,permit_number' ||
    typeof row.object_id !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(row.object_id) ||
    typeof row.permit_number !== 'string' ||
    !/^\d{7}-\d{3}-[A-Z]{2}$/.test(row.permit_number)
  )
    throw Error('Use an unchanged DEP permit list row')
  return (
    'OBJECTID=' +
    row.object_id +
    " AND PERMIT_ID='" +
    row.permit_number +
    "' AND " +
    range(row.action_date, row.action_date)
  )
}
const query = (where) => ({
  where: [where],
  outFields: ['*'],
  returnGeometry: ['false'],
  orderByFields: ['OBJECTID ASC'],
  f: ['json'],
})
function records(body) {
  if (body.error || body.exceededTransferLimit || !Array.isArray(body.features))
    throw Error('Missing or truncated DEP response')
  return body.features.map((f) => f.attributes)
}
function key(r) {
  if (
    !Number.isSafeInteger(r.OBJECTID) ||
    r.PERMIT_STATUS !== 'Issued' ||
    !['Issued', 'Effective'].includes(r.AGENCY_ACTION) ||
    r.STATE !== 'FL' ||
    r.DISTRICT !== 'NED' ||
    !Object.hasOwn(places, r.CITY) ||
    places[r.CITY] !== r.ZIP5 ||
    r.PERMITTING_PROGRAM !== 'ENVIRONMENTAL RESOURCE PERMITTING' ||
    !/^\d+$/.test(r.LOCATION_ID) ||
    r.PERMIT_ID.split('-')[0] !== r.LOCATION_ID.padStart(7, '0') ||
    (r.DOCUMENTS &&
      r.DOCUMENTS !==
        'https://prodenv.dep.state.fl.us/DepNexus/public/facilitysearch?pagination=true&facility.id=ERP_' +
          r.LOCATION_ID)
  )
    throw Error('Conflicting DEP permit, jurisdiction or facility')
  const row = {
    object_id: String(r.OBJECTID),
    permit_number: r.PERMIT_ID,
    action_date: day(r.AGENCY_ACTION_DATE),
  }
  selector(row)
  return row
}
async function request(tools, where) {
  const reply = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: query(where),
  })
  if (reply.status !== 200) throw Error('DEP permit HTTP ' + reply.status)
  return { reply, items: records(reply.json()) }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('Use action dates only')
  const { items } = await request(tools, range(from, to))
  const rows = items.map(key)
  if (
    rows.some((r) => r.action_date < from || r.action_date > to) ||
    new Set(rows.map((r) => r.object_id)).size !== rows.length
  )
    throw Error('Duplicate or out-of-range DEP record')
  return { rows, listed_count: rows.length, portal_total: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('No additional parameters')
  const where = selector(input)
  const { reply, items } = await request(tools, where)
  if (items.length !== 1 || selector(key(items[0])) !== where)
    throw Error('Wrong or missing DEP permit')
  await tools.capture.save('permit', reply)
}
