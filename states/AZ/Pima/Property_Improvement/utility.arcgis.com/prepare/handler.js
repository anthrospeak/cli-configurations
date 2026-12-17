function parcelId(row) {
  const id = String(row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier ?? '')
    .trim()
    .replace(/-/g, '')
    .toUpperCase()
  if (!/^\d{8}[A-Z0-9]$/.test(id)) throw Error('Expected a nine-character Pima parcel ID')
  return id
}

// Parcel-driven workflows use the caller's batch, independently of date range.
export function list({ params }) {
  const rows = params.rows ?? params.parcel_ids?.map((parcel_id) => ({ parcel_id }))
  if (!Array.isArray(rows)) throw Error('Supply rows or parcel_ids in params')
  return rows.map((row) => ({ ...row, request_identifier: parcelId(row) }))
}

async function captureAddress(id, tools) {
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://gisdata.pima.gov/arcgis1/rest/services/GISOpenData/Addresses/MapServer/3/query',
    multiValueQueryString: {
      where: [`PARCEL='${id}'`],
      outFields: [
        'PARCEL,ADR_PRIM,STREET_NO,STREET_DIR,AD_STREET,AD_SUFFIX,SUFFIX_DIR,ZIPCODE,ZIPCITY,LAT,LON',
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

// City of Tucson GIS republishes the Pima Assessor's sales affidavits by parcel.

// City of Tucson's Year Built of Structure layer joins the Pima Assessor's
// 2011 residential and commercial records to parcel boundaries. This
// documents a historical building, without implying that it still stands.
function building(data) {
  const rows = data.features
  if (data.error || data.exceededTransferLimit || rows?.length !== 1)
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
