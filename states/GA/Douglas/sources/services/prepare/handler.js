const url = 'https://services.arcgis.com/S5A11uZvQ48OH97O/arcgis/rest/services/Parcels_County/FeatureServer/0/query'
const clean = value => String(value ?? '').trim().replace(/\s+/g, ' ')
const validId = id => typeof id === 'string' && /^\d{11}$/.test(id) && !/^0+$/.test(id)

function parcel(data, id) {
  const row = data.features?.[0]
  const a = row?.attributes
  if (!validId(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      a?.PIN !== id || clean(a.STATUS) !== 'ACTIVE' ||
      (clean(a.PIN_WG) && clean(a.PIN_WG) !== id) ||
      clean(a.LL_DIST_SE) !== id.slice(0, 7) || clean(a.PARCEL) !== id.slice(7))
    throw Error('Expected one active Douglas parcel with matching PIN components')
  return row
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (!validId(id) || Object.keys(input).length !== 1 || Object.keys(params ?? {}).length)
    throw Error('Expected only a Douglas parcel_id string')
  const response = await tools.http.request({
    url, multiValueQueryString: {
      where: ["PIN='" + id + "'"], f: ['json'], outFields: ['*'],
      returnGeometry: ['true'], outSR: ['4326'], geometryPrecision: ['7'],
    },
  })
  if (response.status !== 200) throw Error('Douglas parcel HTTP ' + response.status)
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
