const url =
  'https://services1.arcgis.com/2AGLxyiJoNiVHKwq/arcgis/rest/services/Stormwater%20Permits/FeatureServer/0/query'
async function query(tools, where) {
  const response = await tools.http.request({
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
  if (response.status !== 200)
    throw Error('Stormwater permit HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error(
      'Invalid or truncated stormwater result. Narrow the date range.',
    )
  return { response, rows: data.features.map((f) => f.attributes) }
}
function key(row) {
  if (
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID <= 0 ||
    row.PermitNumber == null ||
    !Number.isSafeInteger(row.DateApproved) ||
    row.STATUS?.trim() !== 'APPROVED'
  )
    throw Error('Invalid approved permit')
  return {
    object_id: String(row.OBJECTID),
    // Do not put malformed text in the selector or interpolate it into a query.
    permit_number: typeof row.PermitNumber === 'string' && /^\d{2,10}(?:-\d+)?$/.test(row.PermitNumber)
      ? row.PermitNumber : null,
    approved: new Date(row.DateApproved).toISOString().slice(0, 10),
  }
}
export async function list({ from, to, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    ![from, to].every(
      (s) =>
        typeof s === 'string' &&
        /^\d{4}-\d\d-\d\d$/.test(s) &&
        new Date(s).toISOString().slice(0, 10) === s,
    ) ||
    from > to
  )
    throw Error('Expected dates only')
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  const { rows } = await query(
    tools,
    "DateApproved >= DATE '" +
      from +
      "' AND DateApproved < DATE '" +
      end +
      "' AND STATUS LIKE 'APPROVED%' AND PermitNumber IS NOT NULL",
  )
  const keys = rows.filter((r) => r.STATUS.trim() === 'APPROVED').map(key)
  if (
    keys.some((k) => k.approved < from || k.approved > to) ||
    new Set(keys.map((k) => k.object_id)).size !== keys.length
  )
    throw Error('Inconsistent York approval dates or IDs')
  return keys
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    !input ||
    Object.keys(input).sort().join() !== 'approved,object_id,permit_number' ||
    typeof input.object_id !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(input.object_id) ||
    (input.permit_number !== null && (typeof input.permit_number !== 'string' ||
      !/^\d{2,10}(?:-\d+)?$/.test(input.permit_number))) ||
    typeof input.approved !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(input.approved)
  )
    throw Error('Expected unchanged York approval row')
  const { response, rows } = await query(
    tools,
    'OBJECTID=' +
      input.object_id +
      (input.permit_number === null ? '' : " AND PermitNumber='" + input.permit_number + "'") +
      " AND DateApproved >= DATE '" +
      input.approved +
      "' AND DateApproved < DATE '" +
      new Date(Date.parse(input.approved) + 86400000)
        .toISOString()
        .slice(0, 10) +
      "'",
  )
  if (
    rows.length !== 1 ||
    Object.entries(key(rows[0])).some(([k, v]) => input[k] !== v)
  )
    throw Error('York permit missing or inconsistent')
  await tools.capture.save('permit', response)
}
