const endpoint = 'https://data.sandiegocounty.gov/resource/red2-qccu.json'
const permitId = /^PDS[A-Z0-9-]+$/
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
  return rows.map((r) => {
    if (
      !permitId.test(r.record_id) ||
      !r.open_date ||
      r.open_date.slice(0, 10) < from ||
      r.open_date.slice(0, 10) > to
    )
      throw Error('Unexpected PDS record')
    return { request_identifier: r.record_id }
  })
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
      $limit: ['2'],
    },
  })
  if (reply.status !== 200) throw Error('PDS HTTP ' + reply.status)
  const rows = reply.json()
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    rows[0]?.record_id !== id ||
    rows[0].record_type !== 'Building'
  )
    throw Error('No unique identified building record')
  // Retain the exact matching record even when its APN needs rejection offline.
  await tools.capture.save('permits', reply)
}
