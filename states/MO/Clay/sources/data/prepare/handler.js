// Kansas City spans multiple counties. Require the City's Clay district on every permit.
const url = 'https://data.kcmo.org/resource/w8jz-wjgn.json'
const trades = {
  Building: 'GeneralBuilding',
  Mechanical: 'MechanicalHVAC',
  'Fire Sprinkler': 'FireProtectionSystem',
  Electrical: 'Electrical',
  Plumbing: 'Plumbing',
  Demolition: 'Demolition',
}
const types = Object.keys(trades).flatMap((k) =>
  ['Residential', 'Commercial'].map((c) => 'CPPU - ' + k + ' (' + c + ')'),
)
function day(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?)?$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    value < '1901-01-01' ||
    new Date(value.slice(0, 10)).toISOString().slice(0, 10) !==
      value.slice(0, 10)
  )
    throw Error('Invalid permit date')
  return value.slice(0, 10)
}
function permit(rows, id) {
  if (!Array.isArray(rows) || rows.length !== 1)
    throw Error('Expected one city permit')
  const a = rows[0]
  if (
    typeof id !== 'string' ||
    !/^[A-Z0-9][-A-Z0-9.]+$/.test(id) ||
    a.permit_number !== id ||
    a.district !== 'Clay' ||
    !types.includes(a.permit_type) ||
    !a.main_address_line1 ||
    !a.main_address_line2 ||
    (a.main_parcel_number != null &&
      !/^[1-9]\d*$/.test(a.main_parcel_number)) ||
    /^0+$/.test(id) ||
    /^(UNKNOWN|NONE|TBD|TEST|PENDING|N-A)$/.test(id)
  )
    throw Error('Permit identity, jurisdiction, class or address mismatch')
  day(a.issue_date)
  return a
}

async function query(tools, multiValueQueryString) {
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString,
  })
  if (response.status !== 200)
    throw Error('Kansas City permit HTTP ' + response.status)
  return response
}
export async function list({ from, to, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    day(from) !== from ||
    day(to) !== to ||
    from > to
  )
    throw Error('Expected only an inclusive issue date range')
  const filter =
    "district='Clay' AND permit_type IN ('" +
    types.join("','") +
    "') AND issue_date BETWEEN '" +
    from +
    "T00:00:00' AND '" +
    to +
    "T23:59:59.999'"
  const ids = new Set()
  for (let offset = 0; ; offset += 1000) {
    const reply = await query(tools, {
      $where: [filter],
      $order: ['issue_date,permit_number,:id'],
      $limit: ['1000'],
      $offset: [String(offset)],
    })
    const rows = reply.json()
    if (!Array.isArray(rows)) throw Error('Unexpected city response')
    for (const a of rows) {
      const id = a.permit_number
      if (
        a.district !== 'Clay' ||
        !types.includes(a.permit_type) ||
        day(a.issue_date) < from ||
        day(a.issue_date) > to ||
        ids.has(id) ||
        typeof id !== 'string' ||
        !/^[A-Z0-9][-A-Z0-9.]+$/.test(id)
      )
        throw Error('Invalid or duplicate listing')
      ids.add(id)
    }
    if (rows.length < 1000) break
  }
  return [...ids].map((request_identifier) => ({ request_identifier }))
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier
  if (
    Object.keys(params ?? {}).length ||
    typeof id !== 'string' ||
    !/^[A-Z0-9][-A-Z0-9.]+$/.test(id) ||
    Object.keys(input).length !== 1
  )
    throw Error('Use only an unmodified city permit list record')
  const reply = await query(tools, { permit_number: [id] })
  permit(reply.json(), id)
  await tools.capture.save('source', reply)
}
