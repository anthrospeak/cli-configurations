async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (typeof id !== 'string' || !/^[A-Z0-9]{3}[A-Z0-9-][0-9]{8}$/.test(id) ||
      Object.keys(input).length !== 1 || Object.keys(params ?? {}).length)
    throw Error('Expected only a Henry County parcel_id string')
  const response = await tools.http.request({
    url: 'https://services1.arcgis.com/W8nsWsU3ZKxVPuk7/arcgis/rest/services/HenryCountyParcels/FeatureServer/0/query',
    multiValueQueryString: {
      f: ['json'], where: ["PARCEL_ID='" + id + "'"], outFields: ['*'],
      returnGeometry: ['true'], outSR: ['4326'], geometryPrecision: ['7'],
    },
  })
  if (response.status !== 200) throw Error('Henry parcels HTTP ' + response.status)
  const gis = response.json()
  if (gis.error || gis.exceededTransferLimit || gis.features?.length !== 1 ||
      gis.features[0]?.attributes?.PARCEL_ID !== id)
    throw Error('No unique matching Henry County parcel')
  await tools.capture.save('county', response)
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
