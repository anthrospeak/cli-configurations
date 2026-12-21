const url = 'https://gis.kentcountyde.gov/server/rest/services/Parcels/Parcels/FeatureServer/0/query'
const parcel = /^[0-9]-\d{2}-\d{5}-\d{2}-\d{4}-\d{5}$/
function record(data) {
  const f = data.features?.[0],
    a = f?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !parcel.test(a?.Name) ||
    !/[1-9]/.test(a.Name) ||
    a.CAMA !== a.Name.replace(/-/g, '').slice(0, 17) ||
    typeof a.LOCATION !== 'string'
  )
    throw Error('Missing, ambiguous or conflicting Kent parcel')
  return a
}

// This parcel layer carries one issued permit per participating parcel.
// IssueDate is a month/day/year string, not an ArcGIS timestamp.
function date(raw) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  if (!m) throw Error('Invalid permit date')
  const day = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (day < '1901-01-01' || new Date(day).toISOString().slice(0, 10) !== day)
    throw Error('Invalid permit day')
  return day
}
function item(a) {
  if (
    !parcel.test(a.Name) ||
    !Number.isSafeInteger(a.PermitNumber) ||
    a.PermitNumber <= 0 ||
    !Number.isSafeInteger(a.PermitYear) ||
    a.PermitYear < 1901 ||
    a.PermitYear > Number(date(a.IssueDate).slice(0, 4)) ||
    !/^[A-Z0-9-]{1,12}$/.test(a.StructureType || '')
  )
    throw Error('Invalid permit identity')
  return {
    request_identifier: a.Name,
    PermitNumber: String(a.PermitNumber),
    PermitYear: String(a.PermitYear),
    IssueDate: a.IssueDate,
    StructureType: a.StructureType,
  }
}
function query(where, fields = '*') {
  return { where: [where], outFields: [fields], returnGeometry: ['false'], f: ['json'] }
}
function detail(r) {
  return query(
    "Name='" +
      r.request_identifier +
      "' AND PermitYear=" +
      r.PermitYear +
      ' AND PermitNumber=' +
      r.PermitNumber +
      " AND IssueDate='" +
      r.IssueDate +
      "' AND StructureType='" +
      r.StructureType +
      "'",
  )
}

async function request(tools, q) {
  const r = await tools.http.request({ url, method: 'GET', multiValueQueryString: q })
  if (r.status !== 200) throw Error('Kent permit query failed')
  return r
}
export async function list({ tools, params, from, to }) {
  const valid = (d) =>
    typeof d === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(d) &&
    d >= '1901-01-01' &&
    new Date(d).toISOString().slice(0, 10) === d
  if (!valid(from) || !valid(to) || to < from || Object.keys(params ?? {}).length)
    throw Error('Only inclusive issue dates accepted')
  const result = [],
    seen = new Set()
  for (let day = from; day <= to; day = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10)) {
    const [y, m, d] = day.split('-')
    const raw = Number(m) + '/' + Number(d) + '/' + y
    const r = await request(
      tools,
      query(
        "IssueDate='" + raw + "' AND PermitNumber IS NOT NULL",
        'Name,PermitNumber,PermitYear,IssueDate,StructureType',
      ),
    )
    const data = r.json()
    if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
      throw Error('Incomplete permit list')
    for (const f of data.features) {
      const row = item(f.attributes)
      if (row.IssueDate !== raw || seen.has(row.request_identifier))
        throw Error('Duplicate parcel or conflicting permit date')
      seen.add(row.request_identifier)
      result.push(row)
    }
  }
  return result
}
export async function fetch({ input, tools, params }) {
  if (!input || Object.keys(params ?? {}).length) throw Error('Expected a listed permit')
  const expected = item({
    ...input,
    Name: input.request_identifier,
    PermitNumber: Number(input.PermitNumber),
    PermitYear: Number(input.PermitYear),
  })
  if (
    Object.keys(input).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => input[k] !== expected[k])
  )
    throw Error('Expected unchanged permit row')
  const r = await request(tools, detail(expected))
  if (JSON.stringify(item(record(r.json()))) !== JSON.stringify(expected)) throw Error('Permit has changed')
  await tools.capture.save('record', r)
}
