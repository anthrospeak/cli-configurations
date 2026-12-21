const url = 'https://services.arcgis.com/Tbke9ca9DhtF4VIx/arcgis/rest/services/Rockdale_County_Parcels/FeatureServer/38/query'

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'parcel_id') || Object.keys(params || {}).length ||
      typeof input.parcel_id !== 'string' || !/^[0-9A-Z]{10}$/.test(input.parcel_id))
    throw Error('Expected only a ten-character Rockdale parcel_id')

  const reply = await tools.http.request({
    method: 'GET', url,
    multiValueQueryString: {
      where: ["PARCEL_NO='" + input.parcel_id + "'"],
      outFields: ['*'], returnGeometry: ['true'], outSR: ['4326'], f: ['json'],
    },
  })
  if (reply.status !== 200) throw Error('Parcel service HTTP ' + reply.status)
  const data = reply.json()
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      data.features[0].attributes?.PARCEL_NO !== input.parcel_id)
    throw Error('Missing, ambiguous or mismatched Rockdale parcel')
  await tools.capture.save('parcel', reply)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
