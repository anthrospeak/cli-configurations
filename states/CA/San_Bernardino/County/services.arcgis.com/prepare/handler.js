function parcelId(row) {
  if (Object.keys(row).length !== 1 || (row.parcel && Object.keys(row.parcel).length !== 1))
    throw Error('Provide only a parcel selector')
  const id = row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier
  if (typeof id !== 'string' || !/^\d{9}(?:0000)?$/.test(id)) {
    throw Error('Expected a nine-digit San Bernardino parcel number, optionally followed by 0000')
  }
  return id.slice(0, 9)
}

const parcels =
  'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Internal_SB_County_Parcels_ForPublicView/FeatureServer/0/query'

export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Provide only a parcel selector')
  const id = parcelId(input)
  const response = await tools.http.get(
    parcels +
      '?where=' +
      encodeURIComponent("APN='" + id + "'") +
      '&outFields=*&returnGeometry=false&returnCentroid=true&outSR=4326&f=json',
  )
  if (response.status !== 200) throw Error('Parcel lookup HTTP ' + response.status)
  const { features, exceededTransferLimit } = response.json()
  if (exceededTransferLimit || features?.length !== 1 || features[0].attributes.APN !== id) {
    throw Error('Expected one matching county parcel')
  }
  await tools.capture.save('parcel', response)
}
