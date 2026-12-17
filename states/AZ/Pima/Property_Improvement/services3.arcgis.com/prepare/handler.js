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

// Tucson republishes Pima's residential appraisal records. Only use a unique
// assessed dwelling with a construction year, never a permit or inspection date.
function dwelling(data) {
  const rows = data.features
  if (data.error || data.exceededTransferLimit || rows?.length !== 1)
    throw Error('Expected one Pima residential appraisal')
  const row = rows[0].attributes
  if (
    !/^\d{8}[A-Z0-9]$/.test(row.PARCEL) ||
    row.DATASOURCE !== 'Residential (MAS)' ||
    !Number.isInteger(row.YEAR) ||
    row.YEAR < 1800 ||
    row.YEAR > 2024 ||
    !(row.SQFT > 0)
  )
    throw Error('Missing assessed dwelling or year built')
  return row
}

export const config = { timeoutMs: 90000 }
export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const res = await tools.http.request({
    method: 'GET',
    url: 'https://services3.arcgis.com/9coHY2fvuFjG9HQX/arcgis/rest/services/MASParcels2024/FeatureServer/0/query',
    multiValueQueryString: {
      where: [`PARCEL='${id}'`],
      outFields: ['PARCEL,YEAR,SQFT,DATASOURCE,SITE_ADDRESS,SPT_DESC,legal_desc'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (res.status !== 200) throw Error('Tucson MAS HTTP ' + res.status)
  if (dwelling(res.json()).PARCEL !== id) throw Error('Appraisal parcel mismatch')
  await captureAddress(id, tools)
  await tools.capture.save('dwelling', res)
}
