function parcelId(row) {
  const id = row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier
  if (typeof id !== 'string' || !/^\d{9}(?:0000)?$/.test(id)) {
    throw Error('Expected a nine-digit San Bernardino parcel number, optionally followed by 0000')
  }
  return id.slice(0, 9)
}

export function list({ params }) {
  const rows = params.rows ?? params.parcel_ids?.map((parcel_id) => ({ parcel_id }))
  if (!Array.isArray(rows)) throw Error('Provide params.rows or params.parcel_ids')
  rows.forEach(parcelId)
  return rows
}

const parcels =
  'https://services.arcgis.com/aA3snZwJfFkVyDuP/arcgis/rest/services/Internal_SB_County_Parcels_ForPublicView/FeatureServer/0/query'

export async function fetch({ input, tools }) {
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
