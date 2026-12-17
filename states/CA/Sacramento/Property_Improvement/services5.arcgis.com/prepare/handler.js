const endpoint = 'https://services5.arcgis.com/54falWtcpty3V47Z/ArcGIS/rest/services/BldgPermitIssued_Archive/FeatureServer/0/query'

function issueDate(value) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value)
  if (!m) return null
  const date = [m[3], m[1], m[2]].join('-')
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date ? date : null
}

// Status_Date is a text field, so a lexical range would cross years incorrectly.
function* windows(from, to) {
  let dates = []
  for (let day = Date.parse(from); day <= Date.parse(to); day += 86400000) {
    const [year, month, date] = new Date(day).toISOString().slice(0, 10).split('-')
    dates.push("'" + [month, date, year].join('/') + "'")
    if (dates.length === 31 || day === Date.parse(to)) {
      yield "Rpt_Status='Issued' AND Status_Date IN (" + dates.join(',') + ')'
      dates = []
    }
  }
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
      const page = await query(tools, range, 'OBJECTID,Application,Status_Date', offset)
      for (const row of page.rows) {
        const issued = issueDate(row.Status_Date)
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
  const { response, rows, more } = await query(tools, 'OBJECTID=' + id, 'OBJECTID,Application,Parcel_No,Address,ZIP,Type,Sub_Type,Activity_Code,Rpt_Status,Status_Date,Current_Status')
  const row = rows[0]
  if (more || rows.length !== 1 || String(row.OBJECTID) !== id || row.Application !== number ||
      row.Rpt_Status !== 'Issued' || !issueDate(row.Status_Date) || typeof row.Parcel_No !== 'string' || !/^\d{14}$/.test(row.Parcel_No))
    throw Error('No matching issued permit')
  const parcel = await tools.http.get('https://assessorparcelviewer.saccounty.gov/GISWebService/api/gisapps/parcels/public/' + row.Parcel_No)
  if (parcel.status !== 200 || parcel.json()?.APN !== row.Parcel_No) throw Error('Permit assessor parcel mismatch')
  await tools.capture.save('permit', response)
  await tools.capture.save('parcel', parcel)
}
