// City of Lakeland IMS archive. Project records and undated applications are separate.
const url = 'https://services1.arcgis.com/mcbQY5xNGGGM1vBX/arcgis/rest/services/IMS_Projects_Permits/FeatureServer/6/query'
const fields = 'GLOBALID,TYPE,PERMIT_NO,ISSUED,PERMITORPROJECTTYPE,APPLIED,APPROVED,JOBVALUE,SITE_ADDR,SITE_CITY,SITE_STATE,SITE_ZIP'
const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

// ArcGIS stores UTC instants. Eastern midnight follows the US rules in effect since 2007.
function midnight(ms) {
  const year = new Date(ms).getUTCFullYear()
  const sunday = month => {
    const first = Date.UTC(year, month, 1)
    return first + (7 - new Date(first).getUTCDay()) % 7 * 86400000
  }
  return ms + (ms > sunday(2) + 7 * 86400000 && ms <= sunday(10) ? 4 : 5) * 3600000
}
function day(date) {
  if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date) || date < '2007-01-01' ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
    throw Error('Invalid Lakeland permit date')
  return Date.parse(date)
}
function timestamp(ms) {
  return "TIMESTAMP '" + new Date(ms).toISOString().slice(0, 19).replace('T', ' ') + "'"
}

async function query(tools, where, options) {
  const reply = await tools.http.request({
    url, method: 'GET',
    multiValueQueryString: { f: ['json'], where: [where], returnGeometry: ['false'], ...options },
  })
  if (reply.status !== 200) throw Error('Lakeland permits HTTP ' + reply.status)
  const data = reply.json()
  if (!data || data.error) throw Error('Lakeland query failed')
  return { reply, data }
}

export async function list({ from, to, tools, params }) {
  const start = midnight(day(from))
  const end = midnight(day(to) + 86400000)
  if (start >= end || Object.keys(params ?? {}).length) throw Error('Use only inclusive issue dates')
  const where = "TYPE = 'Permit' AND ISSUED >= " + timestamp(start) + ' AND ISSUED < ' + timestamp(end)
  const { data: { count } } = await query(tools, where, { returnCountOnly: ['true'] })
  if (!Number.isSafeInteger(count) || count < 0) throw Error('Missing permit count')
  const rows = []
  const seen = new Set()
  while (rows.length < count) {
    const { data } = await query(tools, where, {
      outFields: ['GLOBALID,PERMIT_NO,ISSUED'], orderByFields: ['ISSUED ASC,OBJECTID ASC'],
      resultOffset: [String(rows.length)], resultRecordCount: ['1000'],
    })
    if (!Array.isArray(data.features) || !data.features.length) throw Error('Incomplete permit page')
    for (const feature of data.features) {
      const { GLOBALID: id, PERMIT_NO: number, ISSUED: issued } = feature.attributes
      if (typeof id !== 'string' || !guid.test(id) || seen.has(id.toLowerCase()) ||
          typeof number !== 'string' || !number.trim() ||
          !Number.isSafeInteger(issued) || issued < start || issued >= end)
        throw Error('Duplicate or inconsistent permit listing')
      seen.add(id.toLowerCase())
      rows.push({ request_identifier: id, permit_number: number, issued })
    }
    if (rows.length > count || (rows.length === count && data.exceededTransferLimit))
      throw Error('Permit count changed')
  }
  return { rows, portal_total: count, listed_count: rows.length, truncated: false }
}

export async function fetch({ input, tools, params }) {
  if (!input || Object.keys(params ?? {}).length ||
      Object.keys(input).sort().join() !== 'issued,permit_number,request_identifier' ||
      typeof input.request_identifier !== 'string' || !guid.test(input.request_identifier) ||
      typeof input.permit_number !== 'string' || !input.permit_number.trim() || !Number.isSafeInteger(input.issued))
    throw Error('Expected an unchanged Lakeland permit list row')
  const where = "TYPE = 'Permit' AND GLOBALID = '" + input.request_identifier + "'"
  const { reply, data } = await query(tools, where, { outFields: [fields] })
  const row = data.features?.[0]?.attributes
  if (data.exceededTransferLimit || !Array.isArray(data.features) || data.features.length !== 1 ||
      row?.TYPE !== 'Permit' || row.GLOBALID !== input.request_identifier ||
      row.PERMIT_NO !== input.permit_number || row.ISSUED !== input.issued ||
      Object.keys(row).some(key => !fields.split(',').includes(key)))
    throw Error('Inconsistent or missing Lakeland permit')
  await tools.capture.save('permit', reply)
}
