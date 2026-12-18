const endpoint =
  'https://mgmgis.montgomeryal.gov/arcgis/rest/services/HostedDatasets/Construction_Permits/FeatureServer/0/query'
const fields = [
  'OBJECTID',
  'PermitNo',
  'GlobalID',
  'IssuedDate',
  'CodeDetail',
  'PermitDescription',
  'PermitStatus',
]
function validDay(v) {
  return (
    typeof v === 'string' &&
    /^(?:19|20)\d\d-\d\d-\d\d$/.test(v) &&
    !['1900-01-01', '1970-01-01'].includes(v) &&
    Number.isFinite(Date.parse(v)) &&
    new Date(v).toISOString().slice(0, 10) === v
  )
}
function identity(r) {
  if (
    !Number.isSafeInteger(r?.OBJECTID) ||
    r.OBJECTID < 1 ||
    typeof r.PermitNo !== 'string' ||
    !/^[A-Z]{2,5}\d{6,}$/.test(r.PermitNo) ||
    !/^\{[A-F\d]{8}(?:-[A-F\d]{4}){3}-[A-F\d]{12}\}$/i.test(r.GlobalID) ||
    !validDay(r.IssuedDate)
  )
    throw Error('Invalid issued permit identity')
}
function work(r) {
  return (
    ['Building', 'Electric', 'Mechanic', 'Plumbing', 'Gas'].includes(r.CodeDetail) &&
    !!r.PermitDescription?.trim() &&
    !/OCCUPANCY|LICENSE|REGISTRATION|ADMINISTRATIVE|ZONING VERIFICATION/i.test(
      r.PermitDescription,
    ) &&
    ['ISSUED', 'COMPLETED', 'EXPIRED', 'CANCELLED', 'ON HOLD', 'IN PROGRESS'].includes(
      r.PermitStatus,
    )
  )
}
function query(r) {
  return {
    where: [
      'OBJECTID=' +
        r.OBJECTID +
        " AND PermitNo='" +
        r.PermitNo +
        "' AND IssuedDate=DATE '" +
        r.IssuedDate +
        "'",
    ],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function detail(data) {
  const r = data.features?.[0]?.attributes
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1 || !r)
    throw Error('Missing or ambiguous permit')
  identity(r)
  if (
    !work(r) ||
    !r.PhysicalAddress?.trim() ||
    Number(r.Year) !== Number(r.IssuedDate.slice(0, 4)) ||
    Number(r.Month) !== Number(r.IssuedDate.slice(5, 7))
  )
    throw Error('Invalid permit, issue period or job site')
  return r
}
async function get(tools, multiValueQueryString) {
  const response = await tools.http.request({ url: endpoint, method: 'GET', multiValueQueryString })
  if (response.status !== 200) throw Error('City construction permits HTTP ' + response.status)
  return response
}
export async function list({ from, to, tools, params = {}, ...extra }) {
  if (
    Object.keys(extra).length ||
    Object.keys(params).length ||
    !validDay(from) ||
    !validDay(to) ||
    from > to
  )
    throw Error('Use issue dates only')
  const rows = [],
    seen = new Set()
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10)
    let offset = 0,
      last = 0
    while (true) {
      const response = await get(tools, {
        where: ["IssuedDate = DATE '" + day + "'"],
        outFields: [fields.join(',')],
        orderByFields: ['OBJECTID'],
        resultOffset: [String(offset)],
        resultRecordCount: ['500'],
        returnGeometry: ['false'],
        f: ['json'],
      })
      const data = response.json()
      if (
        data.error ||
        !Array.isArray(data.features) ||
        (!data.features.length && data.exceededTransferLimit)
      )
        throw Error('Incomplete issue-date page')
      for (const { attributes: r } of data.features) {
        if (
          !r ||
          Object.keys(r).length !== fields.length ||
          !fields.every((k) => Object.hasOwn(r, k)) ||
          r.IssuedDate !== day ||
          !Number.isSafeInteger(r.OBJECTID) ||
          r.OBJECTID <= last ||
          seen.has(r.OBJECTID)
        )
          throw Error('Unexpected, duplicate or out-of-range permit row')
        seen.add(r.OBJECTID)
        last = r.OBJECTID
        if (!work(r)) continue
        identity(r)
        rows.push(r)
      }
      if (!data.exceededTransferLimit) break
      offset += data.features.length
    }
  }
  const excluded = seen.size - rows.length
  return {
    rows,
    portal_total: seen.size,
    listed_count: rows.length,
    truncated: false,
    gaps: excluded ? [excluded + ' administrative, void or unclassified records excluded'] : [],
  }
}
export async function fetch({ input, tools, params = {}, ...extra }) {
  if (
    Object.keys(extra).length ||
    Object.keys(params).length ||
    !input ||
    Object.keys(input).length !== fields.length ||
    !fields.every((k) => Object.hasOwn(input, k))
  )
    throw Error('Use an unchanged permit list row')
  identity(input)
  if (!work(input)) throw Error('Not a construction permit')
  const response = await get(tools, query(input))
  const r = detail(response.json())
  if (fields.some((k) => r[k] !== input[k])) throw Error('Permit changed since listing')
  await tools.capture.save('permit', response)
}
