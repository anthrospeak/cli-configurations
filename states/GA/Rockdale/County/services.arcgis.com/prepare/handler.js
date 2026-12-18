const url = 'https://services.arcgis.com/Tbke9ca9DhtF4VIx/arcgis/rest/services/Rockdale_County_Parcels/FeatureServer/38/query'

export async function fetch({ input, params, tools }) {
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
