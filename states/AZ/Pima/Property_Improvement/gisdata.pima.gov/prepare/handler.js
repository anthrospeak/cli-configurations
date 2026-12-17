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

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const parcel = await query(tools, 12, `PARCEL='${id}'`, 'PARCEL,LAT,LON')
  if (parcel.rows.length !== 1 || parcel.rows[0].PARCEL !== id) throw Error('Parcel mismatch')

  // The county publishes development permit polygons without a parcel ID.
  // Associate them only where they contain this parcel's published centroid.
  const { LAT, LON } = parcel.rows[0]
  if (!Number.isFinite(LAT) || !Number.isFinite(LON)) throw Error('Missing parcel centroid')
  const permits = await query(
    tools,
    7,
    'AA_ALT_ID IS NOT NULL AND APPR_DATE IS NOT NULL',
    'AA_ALT_ID,AA_STATUS,DP_TYPE,APPR_DATE,PROJ_NUM1,JURIS',
    {
      geometry: [LON + ',' + LAT],
      geometryType: ['esriGeometryPoint'],
      inSR: ['4326'],
      spatialRel: ['esriSpatialRelIntersects'],
    },
  )
  await captureAddress(id, tools)
  await tools.capture.save('parcel', parcel.response)
  await tools.capture.save('permits', permits.response)
}
