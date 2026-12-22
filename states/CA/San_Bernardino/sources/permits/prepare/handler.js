// Adelanto Permitted Units. BP_ISSUE_DT1 is a calendar date, not a timestamp.
// A multi-permit project has no breakdown of its individual permits.
const url = 'https://services.arcgis.com/OfAHRiWmqictxCRg/arcgis/rest/services/Permitted_Units_2021_2025/FeatureServer/0/query'
const fields = 'FID,JURIS_NAME,CNTY_NAME,APN,STREET_ADDRESS,JURS_TRACKING_ID,UNIT_CAT,BP_ISSUE_DT1,NO_BUILDING_PERMITS,STD_ADDRESS'
const scope = "CNTY_NAME = 'San Bernardino' AND JURIS_NAME = 'ADELANTO' AND NO_BUILDING_PERMITS = 1"

function date(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}

function valid(row) {
  return typeof row?.request_identifier === 'string' && /^[1-9]\d*$/.test(row.request_identifier) &&
    Number.isSafeInteger(Number(row.request_identifier)) && date(row.issued) &&
    typeof row.tracking_id === 'string' && /^[A-Za-z0-9-]+$/.test(row.tracking_id)
}

async function query(tools, where, options) {
  const reply = await tools.http.request({
    url, method: 'GET',
    multiValueQueryString: { f: ['json'], where: [where], returnGeometry: ['false'], ...options },
  })
  if (reply.status !== 200) throw Error('Adelanto permits HTTP ' + reply.status)
  const data = reply.json()
  if (!data || data.error) throw Error('Adelanto permit query failed')
  return { reply, data }
}

export async function list({ from, to, tools, params }) {
  if (!date(from) || !date(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('Expected inclusive issue dates only')
  const where = scope + " AND BP_ISSUE_DT1 >= DATE '" + from + "' AND BP_ISSUE_DT1 <= DATE '" + to + "'"
  const { data: { count } } = await query(tools, where, { returnCountOnly: ['true'] })
  if (!Number.isSafeInteger(count) || count < 0) throw Error('Missing permit count')
  const rows = []
  const seen = new Set()
  while (rows.length < count) {
    const { data } = await query(tools, where, {
      outFields: ['FID,JURS_TRACKING_ID,BP_ISSUE_DT1'], orderByFields: ['BP_ISSUE_DT1 ASC,FID ASC'],
      resultOffset: [String(rows.length)], resultRecordCount: ['50'],
    })
    if (!Array.isArray(data.features) || !data.features.length) throw Error('Incomplete permit page')
    for (const { attributes: a } of data.features) {
      const row = { request_identifier: String(a.FID), tracking_id: a.JURS_TRACKING_ID, issued: a.BP_ISSUE_DT1 }
      if (!Number.isSafeInteger(a.FID) || seen.has(a.FID) || !valid(row) || row.issued < from || row.issued > to)
        throw Error('Duplicate or inconsistent Adelanto listing')
      seen.add(a.FID)
      rows.push(row)
    }
    if (rows.length > count || (rows.length === count && data.exceededTransferLimit))
      throw Error('Adelanto permit count changed')
  }
  return { rows, portal_total: count, listed_count: rows.length, truncated: false }
}

export async function fetch({ input, tools, params }) {
  if (!valid(input) || Object.keys(input).sort().join() !== 'issued,request_identifier,tracking_id' ||
      Object.keys(params ?? {}).length)
    throw Error('Expected an unchanged Adelanto list row')
  const where = scope + ' AND FID = ' + input.request_identifier +
    " AND BP_ISSUE_DT1 = DATE '" + input.issued + "' AND JURS_TRACKING_ID = '" + input.tracking_id + "'"
  const { reply, data } = await query(tools, where, { outFields: [fields] })
  const a = data.features?.[0]?.attributes
  if (data.exceededTransferLimit || !Array.isArray(data.features) || data.features.length !== 1 ||
      a?.FID !== Number(input.request_identifier) || a.JURS_TRACKING_ID !== input.tracking_id ||
      a.BP_ISSUE_DT1 !== input.issued || a.NO_BUILDING_PERMITS !== 1 || a.JURIS_NAME !== 'ADELANTO' ||
      a.CNTY_NAME !== 'San Bernardino' || Object.keys(a).some(key => !fields.split(',').includes(key)))
    throw Error('Inconsistent Adelanto permit')
  await tools.capture.save('permit', reply)
}
