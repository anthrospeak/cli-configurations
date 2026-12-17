const endpoint = 'https://data.sandiegocounty.gov/resource/red2-qccu.json'
const permitId = /^PDS[A-Z0-9-]+$/
export async function list({ from, to, tools }) {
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

export async function fetch({ input, tools }) {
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
    rows.length !== 1 ||
    rows[0].record_id !== id ||
    rows[0].record_type !== 'Building' ||
    !/^\d{3}-\d{3}-\d{2}-\d{2}$/.test(rows[0].parcel_number)
  )
    throw Error('No unique identified building record')
  await tools.capture.save('permits', reply)
  await captureParcel(tools, rows[0].parcel_number.replace(/-/g, ''))
}

async function captureParcel(tools, apn) {
  const reply = await tools.http.request({
    method: 'GET',
    url: 'https://geo.sandag.org/server/rest/services/Hosted/Parcels/FeatureServer/0/query',
    multiValueQueryString: {
      where: [`apn='${apn}'`],
      outFields: ['*'],
      returnGeometry: ['false'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('SANDAG HTTP ' + reply.status)
  const data = reply.json()
  if (
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.features[0].attributes.apn !== apn
  ) {
    throw Error('Expected one matching SANDAG parcel')
  }
  await tools.capture.save('parcel', reply)
}
