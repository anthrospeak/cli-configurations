// APNs are identifiers. Keep leading zeros and reject incomplete parcel numbers.
function apnOf(row) {
  const id = row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier
  if (typeof id !== 'string' || !/^(?:\d{10}|\d{3}-\d{3}-\d{2}-\d{2})$/.test(id)) {
    throw Error('Expected a ten-digit San Diego APN')
  }
  return id.replace(/-/g, '')
}

export function list({ params }) {
  const rows = params.rows ?? params.parcel_ids
  if (!Array.isArray(rows)) throw Error('Provide params.rows or params.parcel_ids for APN lookup')
  return rows.map((row) => ({
    request_identifier: apnOf(typeof row === 'string' ? { parcel_id: row } : row),
  }))
}

export async function fetch({ input, tools }) {
  const apn = apnOf(input)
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
