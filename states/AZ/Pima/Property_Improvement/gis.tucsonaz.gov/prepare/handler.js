const service =
  'https://gis.tucsonaz.gov/arcgis/rest/services/PublicMaps/PermitsCode/MapServer/85/query'
const numberField = 'NUMBER'
const dateField = 'ISSUEDATE'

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
    'PARCEL,ADDRESS,UNITORSUITE,NUMBER,TYPE,WORKCLASS,APPLYDATE,ISSUEDATE,COMPLETEDATE,STATUS',
  )
  const row = result.features[0]?.attributes
  if (
    result.features.length !== 1 ||
    row[numberField] !== id ||
    !Number.isSafeInteger(row[dateField]) ||
    row[dateField] <= 0
  )
    throw Error('No unique dated permit matching the index')
  if (!/^\d{8}[A-Z0-9]$/.test(row.PARCEL) || !row.ADDRESS?.trim())
    throw Error('Missing Tucson permit site')
  await captureAddress(row.PARCEL, tools)
  await tools.capture.save('permits', result.response)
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
