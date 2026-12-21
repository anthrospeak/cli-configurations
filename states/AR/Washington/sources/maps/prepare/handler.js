const layer = 'https://maps.fayetteville-ar.gov/server/rest/services/Land_Records/MapServer/0/query'
const tidy = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const valid = (id) => typeof id === 'string' && /^(?!000-00000-000)\d{3}-\d{5}-\d{3}$/.test(id)
function query(id) {
  return {
    where: ["PARCELID='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}

function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Missing or nonunique Fayetteville parcel')
  const a = data.features[0].attributes
  // Restrict the city service to Washington County's Fayetteville tax parcels.
  if (
    !valid(id) ||
    a.PARCELID !== id ||
    !id.startsWith('765-') ||
    tidy(a.SITECITY).toUpperCase() !== 'FAYETTEVILLE' ||
    a.SITESTATE !== 'AR' ||
    !/^727(?:01|03|04|30|64)$/.test(a.SITEZIP5)
  )
    throw Error('Wrong parcel or unsupported Fayetteville site')
  const street = tidy(a.SITEADDRESS).toUpperCase()
  if (
    !/^[1-9]\d*[A-Z]? [A-Z0-9]/.test(street) ||
    /^9{4,} /.test(street) ||
    /\b(?:NULL|UNKNOWN|UNK|NONE|NA|TBA|TBD|PLACEHOLDER|NO ADDRESS|NO NAME|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDETERMINED|REDACTED|PENDING|VACANT|MULTIPLE|NOT ASSIGNED|PO BOX)\b/.test(
      street,
    )
  )
    throw Error('No clear Fayetteville street')
  return a
}
async function acquireParcel({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input ?? {}).length !== 1 ||
    !valid(input?.parcel_id)
  )
    throw Error('Expected only parcel_id')
  const response = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: query(input.parcel_id),
  })
  if (response.status !== 200) throw Error('Fayetteville GIS HTTP ' + response.status)
  parcel(response.json(), input.parcel_id)
  await tools.capture.save('parcel', response)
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
