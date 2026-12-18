// Temple stores permits in annual layers by fiscal year (October through September).
const service = 'https://arcgiswap02.ci.temple.tx.us/arcgiswap02/rest/services/PermitStatus/MapServer/'
const layers = { 2021: 5, 2022: 4, 2023: 3, 2024: 2, 2025: 1, 2026: 9, 2027: 10 }
const day = ms => new Date(ms).toISOString().slice(0, 10)
const fiscal = date => Number(date.slice(0, 4)) + (date.slice(5, 7) >= '10' ? 1 : 0)
const endpoint = year => service + layers[year] + '/query'
const valid = id => typeof id === 'string' && /^FY-\d{2}-[1-9]\d*-[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(id)
const states = {
  'Approved (Issued) - AP': 'Permitted', 'Closed - Approved - CL-AP': 'Completed',
  'Closed - Certificate of Occupancy': 'Completed', 'Closed - Building Final': 'Completed',
  'Closed - Final Inspection': 'Completed',
}
function rows(data, year) {
  if (!layers[year] || data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Failed, unsupported or incomplete Temple permit query')
  return data.features.map(({ attributes: a }) => {
    if (!valid(a?.Permit) || Number(a.Permit.slice(3, 5)) !== year % 100 || a.Fiscal_Year !== year ||
        !Number.isSafeInteger(a.Application_Date) || fiscal(day(a.Application_Date)) !== year)
      throw Error('Inconsistent permit number, fiscal layer or application date')
    return a
  })
}
function checked(data, id) {
  if (!valid(id)) throw Error('Invalid Temple permit number')
  const records = rows(data, 2000 + Number(id.slice(3, 5)))
  const first = records[0]
  if (!first || !Object.hasOwn(states, first.Status) || records.some(a =>
    a.Permit !== id || a.Application_Date !== first.Application_Date || a.Type !== first.Type ||
    a.Status !== first.Status || a.Contractor !== first.Contractor || a.Description !== first.Description ||
    (a.Last_Update != null && (!Number.isSafeInteger(a.Last_Update) || a.Last_Update < a.Application_Date))))
    throw Error('Missing, unissued or conflicting Temple permit records')
  // Some records occur twice, with and without an explicit city and ZIP.
  // Keep the fuller address only if the entire street and unit agree.
  const addresses = records.map(a => (a.Address ?? '').trim().toUpperCase().replace(/\s+/g, ' '))
  const full = addresses.find(s => s.includes(',')) || addresses[0]
  const street = full.split(',')[0]
  if (!street || addresses.some(s => s !== full && s !== street))
    throw Error('Missing or conflicting Temple permit situs')
  return { record: first, address: full }
}

async function request(tools, year, where, fields) {
  if (!layers[year]) throw Error('No verified Temple permit layer for FY ' + year)
  const response = await tools.http.request({
    method: 'GET', url: endpoint(year),
    multiValueQueryString: { where: [where], outFields: [fields], returnGeometry: ['false'], f: ['json'] },
  })
  if (response.status !== 200) throw Error('Temple permits HTTP ' + response.status)
  return response
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || [from, to].some(d => typeof d !== 'string' ||
      !/^\d{4}-\d\d-\d\d$/.test(d) || day(Date.parse(d)) !== d) || from > to)
    throw Error('List by application dates only')
  const result = []
  const seen = new Map()
  for (let date = from; date <= to;) {
    const next = day(Date.parse(date) + 86400000)
    const year = fiscal(date)
    const where = "Application_Date >= DATE '" + date + "' AND Application_Date < DATE '" + next + "'"
    const response = await request(tools, year, where, 'Permit,Application_Date,Fiscal_Year,Status')
    for (const a of rows(response.json(), year)) {
      if (day(a.Application_Date) !== date || (seen.has(a.Permit) && seen.get(a.Permit) !== date))
        throw Error('Permit appears outside the requested day')
      if (!Object.hasOwn(states, a.Status) || seen.has(a.Permit)) continue
      seen.set(a.Permit, date)
      result.push({ permit_number: a.Permit })
    }
    date = next
  }
  return result
}

export async function fetch({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 || !Object.hasOwn(input, 'permit_number') ||
      Object.keys(params || {}).length || !valid(input.permit_number))
    throw Error('Expected only a Temple permit_number from list')
  const id = input.permit_number
  const response = await request(tools, 2000 + Number(id.slice(3, 5)), "Permit = '" + id + "'", '*')
  checked(response.json(), id)
  await tools.capture.save('permit', response)
}
