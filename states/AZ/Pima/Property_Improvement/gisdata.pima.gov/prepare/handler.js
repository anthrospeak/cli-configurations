const service =
  'https://gisdata.pima.gov/arcgis1/rest/services/GISOpenData/LandRecords/MapServer/7/query'
const numberField = 'AA_ALT_ID'
const dateField = 'APPR_DATE'

async function query(tools, where, fields, options = {}) {
  const response = await tools.http.request({
    method: 'GET',
    url: service,
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
      ...options,
    },
  })
  if (response.status !== 200) throw Error('Permit GIS HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit result. Narrow the date range.')
  return { response, features: data.features }
}

// Emit only the stable permit number. The fetch must find its own property.
export async function list({ from, to, tools }) {
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  const where =
    numberField +
    ' IS NOT NULL AND ' +
    dateField +
    " >= DATE '" +
    from +
    "' AND " +
    dateField +
    " < DATE '" +
    end +
    "'"
  const result = await query(tools, where, [numberField, dateField].join(','), {
    orderByFields: [dateField + ',' + numberField],
  })
  const seen = new Set()
  const rows = result.features.map(({ attributes: r }) => {
    const id = r[numberField]?.trim()
    if (
      !/^[A-Z0-9][A-Z0-9-]*$/i.test(id) ||
      seen.has(id) ||
      !Number.isSafeInteger(r[dateField]) ||
      r[dateField] < Date.parse(from) ||
      r[dateField] >= Date.parse(end)
    )
      throw Error('Invalid, stale, or ambiguous permit index')
    seen.add(id)
    return { request_identifier: id }
  })
  return { rows, portalTotal: rows.length, truncated: false }
}

export async function fetch({ input, tools }) {
  const id = input.request_identifier
  if (
    Object.keys(input).length !== 1 ||
    typeof id !== 'string' ||
    !/^[A-Z0-9][A-Z0-9-]*$/i.test(id)
  )
    throw Error('Expected only the published permit number')
  const result = await query(
    tools,
    numberField + "='" + id + "'",
    'AA_ALT_ID,AA_STATUS,DP_TYPE,APPR_DATE,PROJ_NUM1,JURIS',
    { returnGeometry: ['true'], outSR: ['4326'] },
  )
  const row = result.features[0]?.attributes
  if (
    result.features.length !== 1 ||
    row[numberField] !== id ||
    !Number.isSafeInteger(row[dateField]) ||
    row[dateField] <= 0
  )
    throw Error('No unique dated permit matching the index')
  // This layer has no parcel key. Search for address points in the polygon's
  // bounding box and verify containment against the captured rings offline.
  const rings = result.features[0].geometry?.rings
  if (!rings?.length) throw Error('Missing permit polygon')
  const points = rings.flat()
  const x = points.map((p) => p[0]),
    y = points.map((p) => p[1])
  const box = [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)]
  if (!box.every(Number.isFinite)) throw Error('Invalid permit geometry')
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://gisdata.pima.gov/arcgis1/rest/services/GISOpenData/Addresses/MapServer/3/query',
    multiValueQueryString: {
      where: ['1=1'],
      geometry: [box.join(',')],
      geometryType: ['esriGeometryEnvelope'],
      inSR: ['4326'],
      outSR: ['4326'],
      spatialRel: ['esriSpatialRelIntersects'],
      outFields: [
        'PARCEL,ADDRESS,ADR_PRIM,STREET_NO,STREET_DIR,AD_STREET,AD_SUFFIX,SUFFIX_DIR,ZIPCODE,ZIPCITY,LAT,LON',
      ],
      returnGeometry: ['true'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Pima address points HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !data.features?.length)
    throw Error('Missing or incomplete site points')
  await tools.capture.save('sites', response)
  await tools.capture.save('permits', result.response)
}
