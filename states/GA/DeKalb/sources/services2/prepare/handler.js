const url =
  'https://services2.arcgis.com/IxVN2oUE9EYLSnPE/arcgis/rest/services/Building_Permits_2017_2020/FeatureServer/0/query'
const day = 86400000
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(s) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error('Invalid issue date')
  return Date.parse(s)
}
function row(a) {
  if (
    !Number.isSafeInteger(a.OBJECTID) ||
    a.OBJECTID <= 0 ||
    !Number.isSafeInteger(a.APNO) ||
    a.APNO <= 0 ||
    !Number.isSafeInteger(a.Issue_Date)
  )
    throw Error('Missing permit identifiers or issue date')
  return {
    request_identifier: String(a.OBJECTID),
    permit_number: String(a.APNO),
    issue_date: new Date(a.Issue_Date).toISOString().slice(0, 10),
  }
}
async function query(tools, where, fields, extra = {}) {
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
      ...extra,
    },
  })
  if (response.status !== 200) throw Error('DeKalb permit HTTP ' + response.status)
  const data = response.json()
  if (data.error || !Array.isArray(data.features)) throw Error('Invalid permit query')
  return { response, data }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || date(to) < date(from))
    throw Error('Supply only an inclusive date range')
  // Issue_Date is UTC. Keyset paging keeps rows stable across the layer transfer limit.
  const until = new Date(date(to) + day).toISOString().slice(0, 10)
  const where = "Issue_Date >= DATE '" + from + "' AND Issue_Date < DATE '" + until + "'"
  const rows = []
  let last = 0
  for (;;) {
    const { data } = await query(
      tools,
      where + (last ? ' AND OBJECTID > ' + last : ''),
      'OBJECTID,APNO,Issue_Date',
      { orderByFields: ['OBJECTID ASC'] },
    )
    for (const f of data.features) {
      const a = f.attributes,
        r = row(a)
      if (a.OBJECTID <= last || r.issue_date < from || r.issue_date > to)
        throw Error('Duplicate, unordered or out-of-range permit')
      rows.push(r)
      last = a.OBJECTID
    }
    if (!data.exceededTransferLimit) return { rows, listed_count: rows.length }
    if (!data.features.length) throw Error('Incomplete DeKalb permit list')
  }
}
export async function fetch({ input, params, tools }) {
  const positive = (x) =>
    typeof x === 'string' && /^[1-9]\d*$/.test(x) && Number.isSafeInteger(Number(x))
  if (
    Object.keys(params || {}).length ||
    !input ||
    Object.keys(input).length !== 3 ||
    !positive(input.request_identifier) ||
    !positive(input.permit_number)
  )
    throw Error('Expected a listed DeKalb permit')
  date(input.issue_date)
  const where =
    'OBJECTID = ' +
    input.request_identifier +
    ' AND APNO = ' +
    input.permit_number +
    " AND Issue_Date >= DATE '" +
    input.issue_date +
    "' AND Issue_Date < DATE '" +
    new Date(date(input.issue_date) + day).toISOString().slice(0, 10) +
    "'"
  // Free-text comments may contain access instructions. Omit them and personal contact fields.
  const { data, response } = await query(
    tools,
    where,
    'OBJECTID,APNO,PARENT_NO,Site_Property,Ap_Type,Work_Type,Work_Type_Descrip,Property_Type,Issue_Date,COO_Date,Structure_Type,Application_Milestone,Sq_ft,Parcel_ID,Contr_Name,Address,Year',
  )
  if (data.exceededTransferLimit || data.features.length !== 1)
    throw Error('Expected exactly one permit')
  const result = row(data.features[0].attributes)
  if (Object.keys(result).some((k) => result[k] !== input[k]))
    throw Error('Conflicting permit identifiers')
  await tools.capture.save('permit', response)
}
