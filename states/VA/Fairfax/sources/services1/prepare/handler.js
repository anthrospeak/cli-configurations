// Tables of the same Fairfax County DTA assessment record. PARID spacing is significant.
const tables = {
  legal: 'Legal_Data',
  parcel: 'Parcels_Data',
  dwelling: 'Dwelling_Data',
  addition: 'Dwelling_Addition_Data',
  land: 'Land_Data',
  commercial: 'Commercial_Data',
  sales: 'Sales_Data',
  assessment: 'Assessed_Values',
}
const base =
  'https://services1.arcgis.com/ioennV6PpG5Xodq0/arcgis/rest/services/Tax_Administration_Real_Estate_'
const endpoint = (name) => base + tables[name] + '/FeatureServer/0/query'
const validId = (id) =>
  typeof id === 'string' &&
  /^\d{4}[ T][A-Z0-9 -]{3,24}[A-Z0-9]$/.test(id) &&
  !/^0{4} /.test(id)
function check(data, name, id) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Invalid or incomplete DTA ' + name)
  const rows = data.features.map((f) => f.attributes)
  if (
    (['legal', 'parcel'].includes(name) && rows.length !== 1) ||
    (name === 'assessment' && rows.length > 1)
  )
    throw Error('Expected a unique DTA ' + name)
  if (
    rows.some((r) => r.PARID !== id || !Number.isSafeInteger(r.OBJECTID)) ||
    new Set(rows.map((r) => r.OBJECTID)).size !== rows.length
  )
    throw Error('Mismatched or duplicate DTA ' + name)
  return rows
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    !validId(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only the exact Fairfax County parcel_id')
  const id = input.parcel_id
  for (const name of Object.keys(tables)) {
    const response = await tools.http.request({
      url: endpoint(name),
      method: 'GET',
      multiValueQueryString: {
        where: ["PARID='" + id + "'"],
        outFields: ['*'],
        returnGeometry: ['false'],
        f: ['json'],
      },
    })
    if (response.status !== 200)
      throw Error('DTA ' + name + ' HTTP ' + response.status)
    const rows = check(response.json(), name, id)
    if (name === 'legal' && (!rows[0].ADRNO || !rows[0].ADRSTR?.trim()))
      throw Error('Missing site address')
    await tools.capture.save(name, response)
  }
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
