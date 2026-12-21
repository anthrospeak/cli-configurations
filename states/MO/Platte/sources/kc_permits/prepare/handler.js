// Open Data KC terms https://data.kcmo.org/terms
// This site provides applications using data that has been modified for use from its original source, www.data.kcmo.gov, the official open data website of the City of Kansas City. The City of Kansas City makes no claims as to the content, accuracy, timeliness, or completeness of any of the data provided at this site. The data provided at this site is subject to change at any time. It is understood that the data provided at this site is being used at one’s own risk.

const url = 'https://data.kcmo.org/resource/w8jz-wjgn.json'
const fields = 'permit_number,district,permit_type,work_class,permit_status,application_date,issue_date,finaled_date,main_address_line1,main_address_line2,main_parcel_number'
const trades = {
  Building: 'GeneralBuilding', Mechanical: 'MechanicalHVAC',
  'Fire Sprinkler': 'FireProtectionSystem', Electrical: 'Electrical',
  Plumbing: 'Plumbing', Demolition: 'Demolition',
}
const types = Object.keys(trades).flatMap(trade =>
  ['Residential', 'Commercial'].map(use => 'CPPU - ' + trade + ' (' + use + ')'))
const validId = id => typeof id === 'string' && /^[A-Z][A-Z0-9.-]*-\d+(?:-\d+)*$/.test(id)
function day(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?)?$/.test(s) ||
      !Number.isFinite(Date.parse(s)) || s < '1901-01-01' ||
      new Date(s.slice(0, 10)).toISOString().slice(0, 10) !== s.slice(0, 10)) return null
  return s.slice(0, 10)
}
function query(id) {
  return { permit_number: [id], district: ['Platte'], $select: [fields], $limit: ['2'] }
}
function matches(rows, id) {
  const a = rows?.[0]
  return Array.isArray(rows) && rows.length === 1 && a?.permit_number === id &&
    a.district === 'Platte' && types.includes(a.permit_type) && !!day(a.issue_date) &&
    Object.keys(a).every(k => fields.split(',').includes(k))
}

async function get(tools, multiValueQueryString) {
  const res = await tools.http.request({ method: 'GET', url, multiValueQueryString })
  if (res.status !== 200) throw Error('City permit request failed')
  return res
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || !from || !to ||
      day(from) !== from || day(to) !== to || from > to)
    throw Error('Expected inclusive issue dates only')
  const filter = "district='Platte' AND permit_type IN ('" + types.join("','") +
    "') AND issue_date BETWEEN '" + from + "T00:00:00' AND '" + to + "T23:59:59.999'"
  const ids = new Set()
  for (let offset = 0; ; offset += 1000) {
    const res = await get(tools, {
      $select: ['permit_number,district,permit_type,issue_date'],
      $where: [filter], $order: ['issue_date,permit_number,:id'],
      $limit: ['1000'], $offset: [String(offset)],
    })
    const rows = res.json()
    if (!Array.isArray(rows)) throw Error('Invalid permit listing')
    for (const a of rows) {
      const id = a?.permit_number
      if (!validId(id) || !matches([a], id) || ids.has(id) ||
          day(a.issue_date) < from || day(a.issue_date) > to)
        throw Error('Duplicate or inconsistent permit listing')
      ids.add(id)
    }
    if (rows.length < 1000) break
  }
  return [...ids].map(request_identifier => ({ request_identifier }))
}

export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier
  if (!validId(id) || Object.keys(input).length !== 1 || Object.keys(params ?? {}).length)
    throw Error('Expected one unchanged permit list row')
  const res = await get(tools, query(id))
  if (!matches(res.json(), id)) throw Error('Missing, ambiguous or invalid Platte permit')
  await tools.capture.save('source', res)
}
