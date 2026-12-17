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

// Recheck the listed issue date and permit number on fetch.
export async function list({ from, to, tools, params }) {
  const valid = (day) =>
    typeof day === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  if (!valid(from) || !valid(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('Expected only an ordered pair of issue dates')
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
    return { request_identifier: id, issued_at: r[dateField] }
  })
  return { rows, portalTotal: rows.length, truncated: false }
}

export async function fetch({ input, tools, params }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected Pima fetch parameters')
  const id = input.request_identifier
  if (
    Object.keys(input).length !== 2 ||
    !Number.isSafeInteger(input.issued_at) ||
    typeof id !== 'string' ||
    !/^[A-Z0-9][A-Z0-9-]*$/i.test(id)
  )
    throw Error('Expected one unmodified Tucson permit list row')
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
    row[dateField] !== input.issued_at ||
    row[dateField] <= 0
  )
    throw Error('No unique dated permit matching the index')
  if (!row.ADDRESS?.trim()) throw Error('Missing Tucson permit site')
  await tools.capture.save('permits', result.response)
}
