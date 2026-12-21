// City of Virginia Beach public Building Permits, issue dates are DateOnly.
// Exclude CreatedBy and free text. Fetch all hits for a permit and fail closed
// if the public layer has more than one matching feature.
const url =
  'https://services2.arcgis.com/CyVvlIiUfRBmMQuu/arcgis/rest/services/Building_Permits/FeatureServer/0/query'
const prefix = 'Building_Permits_'
const number = prefix + 'PermitNumber',
  day = prefix + 'IssueDate'
const fields = [
  'Parcels_FeatureToPoint_PROP_ADD',
  ...'PermitNumber PermitType ConstructionTy WorkType ApplicationDat IssueDate FinalDate Status StreetAddress AddressUnit City State Zip GPIN_Text'
    .split(' ')
    .map((k) => prefix + k),
]
const valid = (id) => typeof id === 'string' && /^[A-Z0-9][A-Z0-9-]{2,39}$/.test(id)
const date = (v) =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v
function query(id, issued) {
  return {
    where: [number + "='" + id + "' AND " + day + " = DATE '" + issued + "'"],
    outFields: [fields.join(',')],
    returnGeometry: ['false'],
    resultRecordCount: ['2'],
    f: ['json'],
  }
}
function matches(data, id, issued) {
  const a = data?.features?.[0]?.attributes
  return (
    valid(id) &&
    date(issued) &&
    !data.error &&
    !data.exceededTransferLimit &&
    Array.isArray(data.features) &&
    data.features.length === 1 &&
    a?.[number] === id &&
    a[day] === issued &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  )
}
async function get(tools, multiValueQueryString) {
  const res = await tools.http.request({ url, method: 'GET', multiValueQueryString })
  if (res.status !== 200) throw Error('PERMIT_HTTP_ERROR')
  return res
}
export async function list({ from, to, params, tools }) {
  if (!date(from) || !date(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('INVALID_ISSUE_WINDOW')
  const reply = await get(tools, {
    where: [day + " >= DATE '" + from + "' AND " + day + " <= DATE '" + to + "'"],
    outFields: [number + ',' + day],
    returnGeometry: ['false'],
    orderByFields: [day + ',' + number],
    resultRecordCount: ['2000'],
    f: ['json'],
  })
  const data = reply.json()
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length >= 2000
  )
    throw Error('INVALID_OR_OVERSIZE_WINDOW')
  const seen = new Map()
  for (const f of data.features) {
    const id = f?.attributes?.[number],
      issued = f?.attributes?.[day]
    if (
      !valid(id) ||
      !date(issued) ||
      issued < from ||
      issued > to ||
      (seen.has(id) && seen.get(id) !== issued)
    )
      throw Error('INVALID_PERMIT_KEY')
    seen.set(id, issued)
  }
  const rows = Array.from(seen, ([request_identifier, issued]) => ({ request_identifier, issued }))
  return { rows, listed_count: rows.length, truncated: false, gaps: [] }
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier,
    issued = input?.issued
  if (
    Object.keys(input ?? {})
      .sort()
      .join() !== 'issued,request_identifier' ||
    !valid(id) ||
    !date(issued) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_LIST_ROW')
  const res = await get(tools, query(id, issued))
  if (!matches(res.json(), id, issued)) throw Error('INVALID_PERMIT_ROWS')
  await tools.capture.save('permit', res)
}
