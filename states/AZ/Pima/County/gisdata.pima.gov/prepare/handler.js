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

const service = 'https://gisdata.pima.gov/arcgis1/rest/services/GISOpenData/LandRecords/MapServer'

async function query(tools, layer, where, fields, spatial = {}) {
  const response = await tools.http.request({
    method: 'GET',
    url: service + '/' + layer + '/query',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
      ...spatial,
    },
  })
  if (response.status !== 200) throw Error('Pima GIS HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !data.features?.length) {
    throw Error('No complete matching records in Pima GIS layer ' + layer)
  }
  return { response, rows: data.features.map((feature) => feature.attributes) }
}

async function captureAddress(id, tools) {
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://gisdata.pima.gov/arcgis1/rest/services/GISOpenData/Addresses/MapServer/3/query',
    multiValueQueryString: {
      where: [`PARCEL='${id}'`],
      outFields: [
        'PARCEL,ADR_PRIM,ADDRESS,STREET_NO,STREET_DIR,AD_STREET,AD_SUFFIX,SUFFIX_DIR,ZIPCODE,ZIPCITY,LAT,LON',
      ],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Pima addresses HTTP ' + response.status)
  const data = response.json()
  if (
    data.error ||
    data.exceededTransferLimit ||
    !data.features?.length ||
    data.features.some((f) => f.attributes.PARCEL !== id)
  )
    throw Error('No matching parcel address')
  await tools.capture.save('addresses', response)
}

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const parcel = await query(
    tools,
    12,
    `PARCEL='${id}'`,
    'PARCEL,ADDRESS_OL,LEGAL1,LEGAL2,LEGAL3,LEGAL4,LEGAL5,TRS_OL,LOT_R,GISACRES,LAT,LON,CURZONE_OL,PARCEL_USE,TAXYR,FCV,LIMNET',
  )
  if (parcel.rows.length !== 1 || parcel.rows[0].PARCEL !== id) throw Error('Parcel mismatch')

  await captureAddress(id, tools)
  await tools.capture.save('parcel', parcel.response)
}
