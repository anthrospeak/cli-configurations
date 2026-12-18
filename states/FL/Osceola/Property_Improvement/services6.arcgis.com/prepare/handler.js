// County construction layers. Filing dates are ArcGIS UTC date values.
const layers = {
  A: 'New_Construction_A_Permits/FeatureServer/7',
  P: 'New_Construction_P_Permits/FeatureServer/6',
}

function day(value) {
  const d = new Date(value).toISOString().slice(0, 10)
  if (typeof value === 'string' && d !== value) throw Error('Invalid calendar date')
  return d
}

async function query(tools, kind, where, fields) {
  const url = 'https://services6.arcgis.com/9zKHLCgIwu2HFA5O/arcgis/rest/services/' + layers[kind] + '/query'
  const response = await tools.http.request({
    method: 'GET', url,
    multiValueQueryString: { where: [where], outFields: [fields], returnGeometry: ['false'], f: ['json'] },
  })
  if (response.status !== 200) throw Error('Osceola permits HTTP ' + response.status)
  const result = response.json()
  if (result.error || result.exceededTransferLimit || !Array.isArray(result.features)) {
    throw Error('Failed or incomplete permit query for layer ' + kind + ', narrow date range')
  }
  const rows = result.features.map(f => f.attributes)
  for (const row of rows) {
    if (!/^[AP]\d+-\d+$/.test(row.Record_ID) || row.Record_ID[0] !== kind ||
        !Number.isSafeInteger(row.File_Date) || row.File_Date <= 0) throw Error('Invalid permit or filing date')
  }
  return { rows, response }
}

export async function list({ params, from, to, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters')
  if (day(from) > day(to)) throw Error('Invalid filing range')
  const end = day(Date.parse(to) + 86400000)
  const where = "File_Date >= DATE '" + from + "' AND File_Date < DATE '" + end + "'"
  const records = new Map()
  for (const kind of Object.keys(layers)) {
    const { rows } = await query(tools, kind, where, 'Record_ID,File_Date')
    for (const row of rows) {
      const filing_date = day(row.File_Date)
      if (filing_date < from || filing_date > to || records.has(row.Record_ID)) {
        throw Error('Ambiguous or out-of-range permit')
      }
      records.set(row.Record_ID, { request_identifier: row.Record_ID, filing_date })
    }
  }
  return [...records.values()]
}

export async function fetch({ params, input, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters')
  const number = input.request_identifier
  if (Object.keys(input).sort().join() !== 'filing_date,request_identifier' ||
      typeof number !== 'string' || !/^[AP]\d+-\d+$/.test(number)) throw Error('Expected a dated permit list row')
  const result = await query(tools, number[0], "Record_ID = '" + number + "'", '*')
  const [row] = result.rows
  if (result.rows.length !== 1 || row.Record_ID !== number ||
      !/^\d{6}[A-Z0-9]{12}$/.test(row.Parcel) || /^0+$/.test(row.Parcel) ||
      input.filing_date !== day(row.File_Date)) {
    throw Error('Expected one matching dated permit with a parcel')
  }
  await tools.capture.save('permit', result.response)
}
