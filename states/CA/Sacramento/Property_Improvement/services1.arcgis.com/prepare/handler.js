const endpoint = 'https://services1.arcgis.com/5NARefyPVtAeuJPU/arcgis/rest/services/Permits/FeatureServer/0/query'

// Pacific time under the US DST rules in force since 2007.
function issueDate(ms) {
  if (!Number.isFinite(ms)) return null
  const year = new Date(ms).getUTCFullYear()
  if (!(year >= 2007 && year <= 9999)) throw Error('Unsupported permit year')
  const sunday = (month, day, hour) => {
    const start = Date.UTC(year, month, day, hour)
    return start + ((7 - new Date(start).getUTCDay()) % 7) * 86400000
  }
  const daylight = ms >= sunday(2, 8, 10) && ms < sunday(10, 1, 9)
  return new Date(ms - (daylight ? 7 : 8) * 3600000).toISOString().slice(0, 10)
}

function* windows(from, to) {
  function midnight(day) {
    const date = new Date(day).toISOString().slice(0, 10)
    const hour = issueDate(day + 7 * 3600000) === date ? '07' : '08'
    return "TIMESTAMP '" + date + ' ' + hour + ":00:00'"
  }
  yield 'ISSUED_DATE >= ' + midnight(Date.parse(from)) + ' AND ISSUED_DATE < ' + midnight(Date.parse(to) + 86400000)
}

async function query(tools, where, fields, offset = 0) {
  const response = await tools.http.request({
    url: endpoint,
    multiValueQueryString: {
      where: [where], f: ['json'], returnGeometry: ['false'], outFields: [fields],
      orderByFields: ['OBJECTID ASC'], resultRecordCount: ['500'], resultOffset: [String(offset)],
    },
  })
  if (response.status !== 200) throw Error('Permit HTTP ' + response.status)
  const page = response.json()
  if (page?.error || !Array.isArray(page?.features)) throw Error('Invalid permit response: ' + JSON.stringify(page?.error))
  return { response, rows: page.features.map(f => f.attributes), more: page.exceededTransferLimit }
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Only issuance dates are supported')
  const rows = []
  const seen = new Set()
  for (const range of windows(from, to)) {
    let offset = 0
    for (;;) {
      const page = await query(tools, range, 'OBJECTID,Application,ISSUED_DATE', offset)
      for (const row of page.rows) {
        const issued = issueDate(row.ISSUED_DATE)
        if (!issued || issued < from || issued > to || !Number.isSafeInteger(row.OBJECTID) || seen.has(row.OBJECTID))
          throw Error('Unexpected or duplicate permit listing')
        seen.add(row.OBJECTID)
        if (row.Application?.trim()) rows.push({ request_identifier: String(row.OBJECTID), permit_number: row.Application })
      }
      if (!page.more) break
      if (!page.rows.length) throw Error('Incomplete permit page')
      offset += page.rows.length
    }
  }
  return { rows, listed_count: rows.length }
}

export async function fetch({ input, params, tools }) {
  const { request_identifier: id, permit_number: number } = input
  if (Object.keys(input).length !== 2 || Object.keys(params ?? {}).length ||
      typeof id !== 'string' || !/^[1-9]\d*$/.test(id) || typeof number !== 'string' || !number.trim())
    throw Error('Expected an unmodified ArcGIS permit listing')
  const { response, rows, more } = await query(tools, 'OBJECTID=' + id, 'OBJECTID,Application,Parcel_Number,Address,Application_Type,Application_Status,ActivityCode,APPLIED_DATE,ISSUED_DATE,FINALED_DATE')
  const row = rows[0]
  if (more || rows.length !== 1 || String(row.OBJECTID) !== id || row.Application !== number ||
      !issueDate(row.ISSUED_DATE) || typeof row.Parcel_Number !== 'string' || !/^\d{14}$/.test(row.Parcel_Number))
    throw Error('No matching issued permit')
  const parcel = await tools.http.get('https://assessorparcelviewer.saccounty.gov/GISWebService/api/gisapps/parcels/public/' + row.Parcel_Number)
  if (parcel.status !== 200 || parcel.json()?.APN !== row.Parcel_Number) throw Error('Permit assessor parcel mismatch')
  await tools.capture.save('permit', response)
  await tools.capture.save('parcel', parcel)
}
