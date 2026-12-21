const layer =
  'https://services5.arcgis.com/A5C0MR9xfkxVRwat/arcgis/rest/services/Parcel_Data/FeatureServer/1/query'
const parcel = /^\d{3}[A-Z]{0,2}(?:-[A-Z0-9]{1,3})?-\d{3}\.\d{2}-(?:[A-Z0-9]+-)?[A-Z0-9]+$/
function check(data, id) {
  const p = data.features?.[0]?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !p ||
    !parcel.test(id) ||
    p.ParcelID !== id ||
    p.COUNTY !== '075' ||
    p.COUNTYID !== 75 ||
    !p.UserAccount ||
    p.UserAccount !== p.CAMAACCT ||
    p.GISKEY !== p.GISLINK ||
    !p.FormattedLocation
  )
    throw Error('Missing or conflicting Rutherford parcel')
  return p
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input ?? {}).length !== 1 ||
    typeof id !== 'string' ||
    !parcel.test(id)
  )
    throw Error('Expected parcel_id only')
  const r = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: {
      where: ["ParcelID='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (r.status !== 200) throw Error('Rutherford GIS HTTP ' + r.status)
  check(r.json(), id)
  await tools.capture.save('parcel', r)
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
