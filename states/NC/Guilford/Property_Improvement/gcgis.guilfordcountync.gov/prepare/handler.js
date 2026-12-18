const endpoint =
  'https://gcgis.guilfordcountync.gov/arcgis/rest/services/Deveolpment_Tracking/Building_Permits/MapServer/0/query'
const jurisdiction = "COUNTY='GUILFORD' AND JURISDICTION='GUILFORD'"

function day(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw Error('Invalid finalization date')
  return Date.parse(value)
}

async function query(tools, args) {
  const url =
    endpoint +
    '?f=json&returnGeometry=false&' +
    Object.entries(args)
      .map(([k, v]) => k + '=' + encodeURIComponent(v))
      .join('&')
  const response = await tools.http.get(url)
  if (response.status !== 200 || response.json().error) throw Error('Building permit query failed')
  return response
}

function identity(row) {
  if (
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID <= 0 ||
    typeof row.PERMITNUMBER !== 'string' ||
    !/^[A-Z0-9-]+$/.test(row.PERMITNUMBER) ||
    !Number.isSafeInteger(row.FINALIZEDATE)
  )
    throw Error('Incomplete permit identifier')
  return {
    request_identifier: row.PERMITNUMBER,
    object_id: String(row.OBJECTID),
    finalized: new Date(row.FINALIZEDATE).toISOString().slice(0, 10),
  }
}

// FINALIZEDATE is the register's close date, not a permit issue date.
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || day(from) > day(to)) throw Error('Expected a date range only')
  const end = new Date(day(to) + 86400000).toISOString().slice(0, 10)
  const where =
    jurisdiction + " AND FINALIZEDATE >= DATE '" + from + "' AND FINALIZEDATE < DATE '" + end + "'"
  const total = (await query(tools, { where, returnCountOnly: 'true' })).json().count
  if (!Number.isSafeInteger(total) || total < 0) throw Error('Missing permit count')
  const rows = []
  const seen = new Set()
  while (rows.length < total) {
    const page = (
      await query(tools, {
        where,
        outFields: 'OBJECTID,PERMITNUMBER,FINALIZEDATE',
        orderByFields: 'OBJECTID',
        resultOffset: rows.length,
        resultRecordCount: 500,
      })
    ).json()
    if (!page.features?.length) throw Error('Short permit result')
    for (const feature of page.features) {
      const row = identity(feature.attributes)
      if (row.finalized < from || row.finalized > to || seen.has(row.object_id))
        throw Error('Inconsistent permit pagination')
      seen.add(row.object_id)
      rows.push(row)
    }
    if (rows.length > total || (page.exceededTransferLimit && rows.length === total))
      throw Error('Inconsistent permit count')
  }
  return { rows, portal_total: total, listed_count: rows.length }
}

export async function fetch({ input, tools, params }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join() !== 'finalized,object_id,request_identifier' ||
    typeof input.object_id !== 'string' ||
    !/^[1-9]\d*$/.test(input.object_id) ||
    typeof input.request_identifier !== 'string' ||
    !/^[A-Z0-9-]+$/.test(input.request_identifier)
  )
    throw Error('Expected a listed permit')
  day(input.finalized)
  const response = await query(tools, { objectIds: input.object_id, outFields: '*' })
  const result = response.json()
  if (result.features?.length !== 1 || result.exceededTransferLimit)
    throw Error('Missing or ambiguous permit')
  const permit = result.features[0].attributes
  const row = identity(permit)
  if (
    permit.COUNTY !== 'GUILFORD' ||
    permit.JURISDICTION !== 'GUILFORD' ||
    Object.keys(row).some((key) => row[key] !== input[key])
  )
    throw Error('Permit identity mismatch')
  await tools.capture.save('permit', response)
}
