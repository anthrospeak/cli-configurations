const endpoint = 'https://data.sandiegocounty.gov/resource/red2-qccu.json'
const permitId = /^PDS[A-Z0-9-]+$/

// The selected PDS fields are scalar. Compare all returned keys, including
// nulls and omitted fields, without relying on JSON object key order.
function identicalRow(a, b) {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key])
}

export async function list({ params, from, to, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters')
  const reply = await tools.http.request({
    method: 'GET',
    url: endpoint,
    multiValueQueryString: {
      record_type: ['Building'],
      $select: ['record_id,open_date'],
      $where: [
        `open_date >= '${from}T00:00:00.000' AND open_date <= '${to}T23:59:59.999' AND parcel_number IS NOT NULL`,
      ],
      $order: ['open_date,record_id'],
      $limit: ['5000'],
    },
  })
  if (reply.status !== 200) throw Error('PDS list HTTP ' + reply.status)
  const rows = reply.json()
  if (!Array.isArray(rows) || rows.length >= 5000)
    throw Error('Incomplete permit list, narrow range')
  const listed = new Map()
  for (const r of rows) {
    if (
      typeof r?.record_id !== 'string' ||
      !permitId.test(r.record_id) ||
      typeof r.open_date !== 'string' ||
      r.open_date.slice(0, 10) < from ||
      r.open_date.slice(0, 10) > to
    )
      throw Error('Unexpected PDS record')
    const previous = listed.get(r.record_id)
    if (previous && !identicalRow(previous, r)) throw Error('Conflicting PDS list entries')
    if (!previous) listed.set(r.record_id, r)
  }
  return Array.from(listed.keys(), (request_identifier) => ({ request_identifier }))
}

export async function fetch({ params, input, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters')
  const id = input.request_identifier
  if (Object.keys(input).length !== 1 || typeof id !== 'string' || !permitId.test(id))
    throw Error('Expected only a PDS record ID')
  const reply = await tools.http.request({
    method: 'GET',
    url: endpoint,
    multiValueQueryString: {
      record_id: [id],
      record_type: ['Building'],
      $select: [
        'record_id,parcel_number,record_type,record_category,primary_scope_code,record_status,open_date,issued_date,street_address,city,state,zip_code',
      ],
      // Request one extra row to detect truncation before accepting duplicates.
      $limit: ['101'],
    },
  })
  if (reply.status !== 200) throw Error('PDS HTTP ' + reply.status)
  const rows = reply.json()
  if (
    !Array.isArray(rows) ||
    rows.length < 1 ||
    rows.length > 100 ||
    rows.some((row) => row?.record_id !== id || row.record_type !== 'Building')
  )
    throw Error('No unique identified building record')
  if (!rows.every((row) => identicalRow(rows[0], row)))
    throw Error('Conflicting PDS building records')
  // Keep all matching rows in the original response, even for an invalid APN.
  await tools.capture.save('permits', reply)
}
