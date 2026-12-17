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

// Tucson PDSD residential building permits. A permit parcel must match exactly.
export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://gis.tucsonaz.gov/arcgis/rest/services/PublicMaps/PermitsCode/MapServer/85/query',
    multiValueQueryString: {
      where: [`PARCEL='${id}'`],
      outFields: ['PARCEL,NUMBER,TYPE,WORKCLASS,APPLYDATE,ISSUEDATE,COMPLETEDATE,STATUS'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Tucson permits HTTP ' + response.status)
  const data = response.json()
  if (
    data.error ||
    data.exceededTransferLimit ||
    !data.features?.length ||
    data.features.some((f) => f.attributes.PARCEL !== id)
  )
    throw Error('No matching Tucson permits')
  if (!data.features.some((f) => f.attributes.NUMBER && Number.isFinite(f.attributes.ISSUEDATE))) {
    throw Error('No issued permits on this parcel')
  }
  await captureAddress(id, tools)
  await tools.capture.save('permits', response)
}
