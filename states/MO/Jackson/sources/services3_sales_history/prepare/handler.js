const url =
  'https://services3.arcgis.com/4LOAHoFXfea6Y3Et/arcgis/rest/services/SalesVerification/FeatureServer/0/query'
const where = (id) => "parcel_id='" + id + "'"
function check(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw Error('Missing or incomplete sales history')
  const seen = new Set()
  return data.features.map((f) => {
    const a = f.attributes
    if (
      !a ||
      a.parcel_id !== id ||
      [a.NewParcel, a.Parcel].some(
        (x) => x && x.trim().replaceAll('-', '') !== id,
      )
    )
      throw Error('Sale parcel identifiers disagree')
    if (!a.OBJECTID || seen.has(a.OBJECTID) || !a.Parcel_Address?.trim())
      throw Error('Missing situs or missing/duplicate sale identity')
    seen.add(a.OBJECTID)
    return a
  })
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).length !== 1 ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{17}$/.test(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a 17-digit parcel_id string is accepted')
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: [where(input.parcel_id)],
      outFields: ['*'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (response.status !== 200)
    throw Error('Jackson County HTTP ' + response.status)
  check(response.json(), input.parcel_id)
  await tools.capture.save('source', response)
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
