function selector(input, params) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{14}$/.test(input.parcel_id) ||
    /^0+$/.test(input.parcel_id)
  )
    throw Error('Only a 14-digit Cook parcel_id is accepted')
  return input.parcel_id
}

const url =
  'https://gis.cookcountyil.gov/traditional/rest/services/CookViewer3Parcels/MapServer/0/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected exactly one CookViewer parcel')
  const f = data.features[0],
    r = f.attributes
  if (
    typeof id !== 'string' ||
    !/^\d{14}$/.test(id) ||
    r.PARID !== id ||
    r.PIN14 !== id ||
    r.PIN10 !== id.slice(0, 10) ||
    r.PIN14_dash?.replace(/-/g, '') !== id ||
    (r.pin != null && r.pin !== id) ||
    r.CUR !== 'Y' ||
    r.DEACTIVAT
  )
    throw Error('Conflicting or inactive Cook PIN')
  return f
}

async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["PIN14='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('CookViewer HTTP ' + response.status)
  parcel(response.json(), id)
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
