const base = 'https://assessormap.bernco.gov/server/rest/services/GIS/'
const current = base + 'Public_Assessor_Parcels/MapServer/0/query'

async function acquireParcel({ input, params, tools }) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'parcel_id') || Object.keys(params || {}).length ||
      typeof input.parcel_id !== 'string' || !/^[1-9]\d{17}$/.test(input.parcel_id))
    throw Error('Expected only an 18-digit Bernalillo parcel_id string')

  async function capture(name, url, geometry) {
    const response = await tools.http.request({
      method: 'GET', url, multiValueQueryString: {
        where: ["UPC='" + input.parcel_id + "'"], f: ['json'], outFields: ['*'],
        returnGeometry: [String(geometry)], ...(geometry ? { outSR: ['4326'] } : {}),
      },
    })
    if (response.status !== 200) throw Error('Assessor HTTP ' + response.status)
    const data = response.json()
    const row = data.features?.[0]?.attributes
    if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
        data.features.length !== 1 || row?.UPC !== input.parcel_id ||
        (url === current && (row.TXTUPC !== input.parcel_id || row.DUPL !== 0)) ||
        (url !== current && row.TAXYR !== '2025'))
      throw Error('Missing, ambiguous or mismatched Bernalillo assessment')
    await tools.capture.save(name, response)
  }
  await capture('parcel', current, true)
  await capture('roll2025', base + 'Public_Tax_2025/MapServer/0/query', false)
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
