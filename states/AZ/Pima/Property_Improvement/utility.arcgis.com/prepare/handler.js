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

// City of Tucson's Year Built of Structure layer joins the Pima Assessor's
// 2011 residential and commercial records to parcel boundaries. This
// documents a historical building, without implying that it still stands.
function building(data) {
  if (data.error)
    throw Error(
      'Historical GIS error ' +
        data.error.code +
        ': ' +
        data.error.message +
        ' ' +
        (data.error.details ?? []).join(' '),
    )
  const rows = data.features
  if (data.exceededTransferLimit || rows?.length !== 1)
    throw Error('Expected one assessed building record')
  const row = rows[0].attributes
  if (
    !/^\d{8}[A-Z0-9]$/.test(row.PARCEL) ||
    !Number.isInteger(row.YR_BUILD) ||
    row.YR_BUILD < 1800 ||
    row.YR_BUILD > 2011
  )
    throw Error('No historical year built for this parcel')
  return row
}

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://utility.arcgis.com/usrsvcs/servers/323d3a65cc234801b58881f7842586d8/rest/services/PublicMaps/PropertyHousing/MapServer/36/query',
    multiValueQueryString: {
      where: [`PARCEL='${id}'`],
      outFields: ['PARCEL,YR_BUILD'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Tucson year built HTTP ' + response.status)
  if (building(response.json()).PARCEL !== id) throw Error('Assessment parcel mismatch')
  await captureAddress(id, tools)
  await tools.capture.save('year-built', response)
}
