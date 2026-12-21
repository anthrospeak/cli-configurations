const url =
  'https://services2.arcgis.com/xSEULKvB31odt3XQ/arcgis/rest/services/AllParcelValues/FeatureServer/1/query'
const tableUrl = url.slice(0, -'/query'.length)
const tableQuery = { f: ['json'] }
function rollYear(table) {
  const match = /^REALPROP(\d{4})$/.exec(table?.name)
  if (!match || table.error || table.id !== 1 || table.type !== 'Table' ||
      table.serviceItemId !== '1e8cdac3a4304bbba56390b92182b2f9')
    throw Error('Missing or conflicting Clarke valuation table')
  return Number(match[1])
}
const idPattern = /^(?=[\d A-Z]*[1-9])\d{3}[A-Z0-9]{0,2} {1,4}[A-Z]?\d{3}[A-Z0-9]{0,4}$/
function query(id) {
  if (typeof id !== 'string' || !idPattern.test(id))
    throw Error('Expected the Clarke map and parcel ID, including internal spaces')
  // The ArcGIS table has both padded and trimmed forms.
  return {
    where: ["PARCEL_NO IN ('" + id + "','" + id.padEnd(20, ' ') + "')"],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('No unique parcel')
  const r = data.features[0].attributes
  if (
    typeof r.PARCEL_NO !== 'string' ||
    r.PARCEL_NO.trimEnd() !== id ||
    !Number.isSafeInteger(r.OBJECTID) ||
    r.OBJECTID < 1 ||
    !/^\d+$/.test(r.REALKEY)
  )
    throw Error('Parcel identification conflict')
  return r
}
async function acquireParcel({ input, params, tools }) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Only parcel_id is accepted')
  const id = input.parcel_id
  const reply = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(id) })
  if (reply.status !== 200) throw Error('Parcel HTTP ' + reply.status)
  record(reply.json(), id)
  const table = await tools.http.request({
    url: tableUrl, method: 'GET', multiValueQueryString: tableQuery,
  })
  if (table.status !== 200) throw Error('Valuation table HTTP ' + table.status)
  rollYear(table.json())
  await tools.capture.save('parcel', reply)
  await tools.capture.save('roll', table)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
