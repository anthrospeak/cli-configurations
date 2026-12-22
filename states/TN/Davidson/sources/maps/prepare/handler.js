const metro = 'https://maps.nashville.gov/'

function parcelId(input, params) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{5}[A-Z0-9]{6,10}$/.test(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only parcel_id with the exact Davidson APN string')
  return input.parcel_id
}

async function captureHistory(tools, kind, pin) {
  const response = await tools.http.get(metro + 'parcelservice/' + kind + 'history/' + pin)
  if (response.status !== 200) throw Error('Metro ' + kind + ' history HTTP ' + response.status)
  const rows = response.json()
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.some((r) => r.pin !== String(pin)) ||
    rows.filter((r) => r.status === 'Current').length !== 1
  )
    throw Error('Missing or conflicting ' + kind + ' history')
  await tools.capture.save(kind, response)
}

async function query(tools, url, where) {
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: [where],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Metro GIS HTTP ' + response.status)
  const data = response.json()
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete Metro query')
  return { response, rows: data.features.map((f) => f.attributes) }
}

async function acquireParcel({ input, params, tools }) {
  const id = parcelId(input, params)
  const url = metro + 'arcgis/rest/services/Cadastral/Parcels/MapServer/0/query'
  const { response, rows } = await query(tools, url, "STANPAR='" + id + "'")
  const p = rows[0]
  if (
    rows.length !== 1 ||
    p.STANPAR !== id ||
    p.APN !== id ||
    !p.PropAddr ||
    !Number.isSafeInteger(p.ParID) ||
    p.ParID <= 0
  ) {
    throw Error('Expected one matching Davidson ownership parcel and PIN')
  }
  await tools.capture.save('parcel-' + id.toLowerCase(), response)
  await captureHistory(tools, 'owner', p.ParID)
  await captureHistory(tools, 'assessment', p.ParID)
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
