// This layer is keyed by the assessor parcel, with no transaction-date index.
function parcelId(row) {
  const value = row.parcel_id ?? row.request_identifier
  if (
    Object.keys(row).length !== 1 ||
    typeof value !== 'string' ||
    !/^\d{3}-?\d{2}-?\d{3}[A-Z0-9]$/i.test(value)
  )
    throw Error('Expected one direct Pima parcel identifier')
  return value.replace(/-/g, '').toUpperCase()
}

// City of Tucson GIS republishes the Pima Assessor's sales affidavits by parcel.
export async function fetch({ input, tools, params }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected Pima fetch parameters')
  const id = parcelId(input)
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://services3.arcgis.com/9coHY2fvuFjG9HQX/arcgis/rest/services/Sold_Parcels/FeatureServer/0/query',
    multiValueQueryString: {
      where: [`PARCEL='${id}'`],
      outFields: [
        'OBJECTID,PARCEL,ADDRESS,SalePrice,RecordingDate,SaleDate,PropertyType,Deed,ZIP,PartialInterest,PersonalProperty,ValidationDescription',
      ],
      returnGeometry: ['false'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Sold Parcels HTTP ' + response.status)
  const data = response.json()
  if (
    data.error ||
    data.exceededTransferLimit ||
    !data.features?.length ||
    data.features.some((f) => f.attributes.PARCEL !== id)
  )
    throw Error('No matching Pima affidavits')
  if (
    !data.features.some(
      (f) => f.attributes.SalePrice > 0 && Number.isFinite(f.attributes.RecordingDate),
    )
  ) {
    throw Error('No priced, recorded affidavit')
  }
  await tools.capture.save('sales', response)
}
