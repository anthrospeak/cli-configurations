const url =
  'https://arc.columbus.gov/arcgis/rest/services/Schemas/BuildingZoning/MapServer/5/query'
async function query(tools, where) {
  const reply = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: [where],
      outFields: ['*'],
      returnGeometry: ['false'],
      orderByFields: ['OBJECTID ASC'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('Columbus HTTP ' + reply.status)
  const data = reply.json()
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error(
      'Invalid or truncated Columbus response. Use a shorter date range.',
    )
  return { reply, rows: data.features.map((f) => f.attributes) }
}
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw Error('Expected a calendar date')
  return s
}
function key(row) {
  if (
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID < 1 ||
    row.B1_PER_GROUP !== 'Building' ||
    typeof row.B1_ALT_ID !== 'string' ||
    !/^[A-Z0-9-]{1,30}$/.test(row.B1_ALT_ID) ||
    typeof row.B1_PARCEL_NBR !== 'string' ||
    !/^010\d{6}$/.test(row.B1_PARCEL_NBR) ||
    !Number.isSafeInteger(row.ISSUED_DT)
  )
    throw Error('Invalid Columbus permit')
  // This layer stores issue dates at local midnight in Ohio.
  const dt = new Date(row.ISSUED_DT)
  if (
    ![4, 5].includes(dt.getUTCHours()) ||
    row.ISSUED_DT % 3600000 ||
    dt.getUTCFullYear() !== row.ISSUED_YEAR
  )
    throw Error('Inconsistent issue date')
  return {
    object_id: String(row.OBJECTID),
    permit_number: row.B1_ALT_ID,
    issue_date: dt.toISOString().slice(0, 10),
  }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || date(from) > date(to))
    throw Error('Expected dates only')
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  // Limit a multi-county city layer to Franklin's Columbus tax district 010.
  const { rows } = await query(
    tools,
    "ISSUED_DT >= DATE '" +
      from +
      "' AND ISSUED_DT < DATE '" +
      end +
      "' AND B1_PARCEL_NBR LIKE '010______' AND B1_PER_GROUP = 'Building'",
  )
  const keys = rows.map(key)
  if (
    new Set(keys.map((k) => k.object_id)).size !== keys.length ||
    keys.some((k) => k.issue_date < from || k.issue_date > to)
  )
    throw Error('Conflicting permit list')
  return keys
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join() !== 'issue_date,object_id,permit_number' ||
    typeof input.object_id !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(input.object_id) ||
    typeof input.permit_number !== 'string' ||
    !/^[A-Z0-9-]{1,30}$/.test(input.permit_number)
  )
    throw Error('Expected unchanged Columbus list row')
  const issued = date(input.issue_date)
  const { reply, rows } = await query(
    tools,
    'OBJECTID = ' +
      input.object_id +
      " AND B1_ALT_ID = '" +
      input.permit_number +
      "' AND ISSUED_DT = DATE '" +
      issued +
      "'",
  )
  if (
    rows.length !== 1 ||
    Object.entries(key(rows[0])).some(([k, v]) => v !== input[k])
  )
    throw Error('Missing or conflicting Columbus permit')
  await tools.capture.save('permit', reply)
}
