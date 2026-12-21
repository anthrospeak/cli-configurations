const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function one(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !data.features[0]?.attributes
  )
    throw Error('Expected exactly one complete City of St. Louis feature')
  return data.features[0].attributes
}
function checkId(id) {
  if (typeof id !== 'string' || !/^\d{11}$/.test(id) || /^0+$/.test(id))
    throw Error('Invalid city parcel identifier')
  return id
}

const url =
  'https://maps8.stlouis-mo.gov/arcgis/rest/services/BUILDING_DIVISION/Demolitions/MapServer/0/query'
function id(value) {
  if (typeof value !== 'string' || !/^DP-\d+-\d{2}$/.test(value))
    throw Error('Invalid issued city demolition permit identifier')
  return value
}
function query(number) {
  return {
    where: ["PermitNumber='" + id(number) + "'"],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0)
    throw Error('Missing or invalid demolition permit date')
  return new Date(ms).toISOString().slice(0, 10)
}
function permit(data, number) {
  const a = one(data)
  if (
    a.PermitNumber !== id(number) ||
    !['Issued', 'Completed'].includes(a.PermitStatus) ||
    !clean(a.ADDRESS)
  )
    throw Error('Conflicting or unissued city demolition permit')
  if (a.ParcelID != null && a.ParcelID !== '') checkId(a.ParcelID)
  const issued = day(a.DateIssued)
  if (
    (a.DateSubmitted != null && day(a.DateSubmitted) > issued) ||
    (a.DateClosed != null && day(a.DateClosed) < issued)
  )
    throw Error('Conflicting demolition dates')
  return a
}

async function get(tools, multiValueQueryString) {
  const r = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString,
  })
  if (r.status !== 200) throw Error('City demolition service HTTP ' + r.status)
  return r
}
export async function list({ from, to, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    ![from, to].every(
      (d) =>
        typeof d === 'string' &&
        /^\d{4}-\d\d-\d\d$/.test(d) &&
        day(Date.parse(d)) === d,
    ) ||
    from > to
  )
    throw Error('Expected inclusive issuance dates only')
  const after = day(Date.parse(to) + 86400000)
  const where =
    "DateIssued >= DATE '" +
    from +
    "' AND DateIssued < DATE '" +
    after +
    "' AND PermitStatus IN ('Issued','Completed')"
  const rows = []
  const seen = new Set()
  for (let offset = 0; ; ) {
    const r = await get(tools, {
      where: [where],
      outFields: ['OBJECTID,PermitNumber,DateIssued,PermitStatus'],
      returnGeometry: ['false'],
      orderByFields: ['OBJECTID'],
      resultOffset: [String(offset)],
      resultRecordCount: ['500'],
      f: ['json'],
    })
    const data = r.json()
    if (
      data.error ||
      !Array.isArray(data.features) ||
      (data.exceededTransferLimit && !data.features.length)
    )
      throw Error('Incomplete demolition query')
    for (const { attributes: a } of data.features) {
      const date = day(a.DateIssued)
      if (
        date < from ||
        date > to ||
        !['Issued', 'Completed'].includes(a.PermitStatus) ||
        seen.has(a.OBJECTID)
      )
        throw Error('Inconsistent issue listing')
      seen.add(a.OBJECTID)
      rows.push({ request_identifier: id(a.PermitNumber) })
    }
    if (!data.exceededTransferLimit) break
    offset += data.features.length
  }
  return rows
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'request_identifier')
  )
    throw Error('Use an unchanged city demolition list row')
  const number = id(input.request_identifier)
  const reply = await get(tools, query(number))
  permit(reply.json(), number)
  await tools.capture.save('source', reply)
}
