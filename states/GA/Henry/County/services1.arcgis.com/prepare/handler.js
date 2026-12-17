const parcels = 'https://arcgis.co.henry.ga.us/server/rest/services/Parcels/MapServer/12/query'

async function get(tools, url, query) {
  const response = await tools.http.request({ url, ...(query ? { multiValueQueryString: query } : {}) })
  if (response.status !== 200) throw Error('Henry County source HTTP ' + response.status)
  return response
}

export async function fetch({ input, params, tools }) {
  const id = input.parcel_id ?? input.parcel?.parcel_identifier ?? input.request_identifier ?? input.source_identifier
  if (typeof id !== 'string' || !/^[A-Z0-9-]{12}$/.test(id) ||
      [input.parcel_id, input.parcel?.parcel_identifier, input.source_identifier].some(v => v != null && v !== id))
    throw Error('Expected one Henry County parcel ID as a string')
  const response = await get(tools, parcels, {
    f: ['json'], where: ["PARCEL_NO='" + id + "'"], returnGeometry: ['false'],
    outFields: ['PARCEL_NO,ST,HOUSE_NUMB,PRE_DIRECT,STREETNAME,POST_TYPE,POST_DIR,UNIT,FULLADDRES,POSTALCITY,ZIP,Venue,INCORPORAT,ACREAGE_1,ZONING,SUBDIVISIO,LANDLOT_1,LANDDISTRI'],
  })
  const data = response.json()
  const row = data.features?.[0]?.attributes
  if (data.exceededTransferLimit || data.features?.length !== 1 || row?.PARCEL_NO !== id || !row.FULLADDRES)
    throw Error('No unique Henry County situs for parcel')
  await tools.capture.save('situs', response)
  const layer = await get(tools, 'https://services1.arcgis.com/W8nsWsU3ZKxVPuk7/arcgis/rest/services/HenryCountyParcels/FeatureServer/0/query', {
    f: ['json'], where: ["PARCEL_ID='" + id + "'"], outFields: ['*'],
    returnGeometry: ['true'], outSR: ['4326'], geometryPrecision: ['7'],
  })
  const gis = layer.json()
  if (gis.features?.length !== 1 || gis.features[0].attributes.PARCEL_ID !== id || gis.exceededTransferLimit)
    throw Error('Henry County parcel layer mismatch')
  await tools.capture.save('county', layer)
}
