const endpoint = 'https://gismaps.newbraunfels.gov/arcserverwa22/rest/services/MapServices/PermitSearch/MapServer/0/query'
const scope = "Permit_County = 'Comal' AND Permit_Group = 'Building'"
const validNumber = id => typeof id === 'string' && /^[A-Z]+\d{2,4}-[A-Z0-9-]+$/.test(id)
const day = ms => new Date(ms).toISOString().slice(0, 10)
const text = s => (s ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const query = (where, fields) => ({
  where: [scope + ' AND ' + where], outFields: [fields], returnGeometry: ['false'], f: ['json'],
})
const byNumber = id => query("CoNB_Permit_Number = '" + id + "'", '*')

function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Failed or truncated New Braunfels permit query')
  return data.features.map(({ attributes: a }) => {
    if (text(a.Permit_County) !== 'COMAL' || text(a.Permit_Group) !== 'BUILDING' ||
        !validNumber(a.CoNB_Permit_Number) || typeof a.uniquePMT_ID !== 'string' || !/^[1-9]\d*$/.test(a.uniquePMT_ID) ||
        !Number.isSafeInteger(a.Permit_Issue_Date) || a.Permit_Issue_Date <= 0)
      throw Error('Unexpected county, group, permit identifier or issue date')
    return a
  })
}

// The map repeats permit attributes for each contractor, registration or applicant.
function checkPermit(rows, id) {
  const fields = ['uniquePMT_ID', 'Permit_Address', 'Permit_Issue_Date', 'Permit_Submit_Date',
    'Permit_Status', 'Permit_Status_Date', 'Permit_Type_Name', 'Permit_TYPE_DESC',
    'Permit_SUBTYPE_DESC', 'Permit_SubCategory_DESC', 'Permit_Classification', 'Permit_Label', 'GISAddrKey']
  if (!rows.length || rows.some(a => a.CoNB_Permit_Number !== id || fields.some(k => a[k] !== rows[0][k])))
    throw Error('Missing, conflicting or ambiguous New Braunfels permit')
  return rows[0]
}

async function request(tools, multiValueQueryString) {
  const response = await tools.http.request({ method: 'GET', url: endpoint, multiValueQueryString })
  if (response.status !== 200) throw Error('New Braunfels permit HTTP ' + response.status)
  return { response, rows: records(response.json()) }
}

export async function list({ from, to, params, tools }) {
  const validDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && day(Date.parse(s)) === s
  if (Object.keys(params || {}).length || !validDate(from) || !validDate(to) || from > to)
    throw Error('List by issue dates only')
  const found = new Map()
  for (let date = from; date <= to;) {
    const next = day(Date.parse(date) + 86400000)
    const where = "Permit_Issue_Date >= DATE '" + date + "' AND Permit_Issue_Date < DATE '" + next + "'"
    const { rows } = await request(tools, query(where, 'CoNB_Permit_Number,uniquePMT_ID,Permit_Issue_Date,Permit_Group,Permit_County'))
    for (const a of rows) {
      const id = a.CoNB_Permit_Number
      const previous = found.get(id)
      if (day(a.Permit_Issue_Date) !== date || (previous &&
          (previous.uniquePMT_ID !== a.uniquePMT_ID || previous.Permit_Issue_Date !== a.Permit_Issue_Date)))
        throw Error('Conflicting permit number or date')
      found.set(id, a)
    }
    date = next
  }
  return [...found.keys()].sort().map(permit_number => ({ permit_number }))
}

export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length || !input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'permit_number') || !validNumber(input.permit_number))
    throw Error('Expected only the listed permit_number')
  const { rows, response } = await request(tools, byNumber(input.permit_number))
  checkPermit(rows, input.permit_number)
  await tools.capture.save('permit', response)
}
