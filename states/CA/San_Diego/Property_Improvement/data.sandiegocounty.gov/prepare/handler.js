// APNs are identifiers. Keep leading zeros and reject incomplete parcel numbers.
function apnOf(row) {
  const id = row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier
  if (typeof id !== 'string' || !/^(?:\d{10}|\d{3}-\d{3}-\d{2}-\d{2})$/.test(id)) {
    throw Error('Expected a ten-digit San Diego APN')
  }
  return id.replace(/-/g, '')
}

const endpoint = 'https://data.sandiegocounty.gov/resource/red2-qccu.json'
const printed = (apn) => apn.replace(/^(\d{3})(\d{3})(\d{2})(\d{2})$/, '$1-$2-$3-$4')

// The group has one required improvement-to-address edge per archive.
// List each permit separately. A bare APN fetches the most recently opened one.
export async function list({ params, tools }) {
  const seeds = params.rows ?? params.parcel_ids
  if (!Array.isArray(seeds)) throw Error('Provide params.rows or params.parcel_ids')
  const rows = []
  for (const seed of seeds) {
    const apn = apnOf(typeof seed === 'string' ? { parcel_id: seed } : seed)
    const result = await tools.http.request({
      url: endpoint,
      method: 'GET',
      multiValueQueryString: {
        parcel_number: [printed(apn)],
        record_type: ['Building'],
        $select: ['record_id,parcel_number'],
        $order: ['record_id'],
        $limit: ['5000'],
      },
    })
    if (result.status !== 200) throw Error('County PDS HTTP ' + result.status)
    const records = result.json()
    if (records.length >= 5000) throw Error('Potentially truncated permit list')
    for (const permit of records) {
      if (permit.parcel_number !== printed(apn) || !permit.record_id)
        throw Error('Unexpected PDS record')
      rows.push({ request_identifier: apn, record_id: permit.record_id })
    }
  }
  return rows
}

export async function fetch({ input, tools }) {
  const parcel = printed(apnOf(input))
  const reply = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      parcel_number: [parcel],
      record_type: ['Building'],
      ...(input.record_id && { record_id: [input.record_id] }),
      $select: [
        'record_id,parcel_number,record_type,record_category,primary_scope_code,record_status,open_date,issued_date',
      ],
      $order: ['open_date DESC,record_id DESC'],
      $limit: ['1'],
    },
  })
  if (reply.status !== 200) throw Error('County PDS HTTP ' + reply.status)
  const rows = reply.json()
  if (
    rows.length !== 1 ||
    rows[0].parcel_number !== parcel ||
    !rows[0].record_id ||
    (input.record_id && rows[0].record_id !== input.record_id)
  )
    throw Error('No matching building permit')
  await tools.capture.save('permits', reply)
  await captureParcel(tools, apnOf(input))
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
