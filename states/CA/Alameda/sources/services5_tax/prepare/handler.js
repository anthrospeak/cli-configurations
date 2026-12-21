const root = 'https://services5.arcgis.com/ROBnTHSNjoZ2Wm1P/arcgis/rest/services/'
function roll(year) {
  return (
    root +
    'Assessor_Office_Secured_Tax_Roll_' +
    year +
    '_to_' +
    (year + 1) +
    '/FeatureServer/' +
    (year === 2026 ? 6 : year === 2021 ? 1 : 0) +
    '/query'
  )
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    Object.keys(params ?? {}).length ||
    typeof id !== 'string' ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    !/^\d{1,3}[A-Z]?-\d{1,4}-\d{1,3}(?:-\d{1,2})?$/.test(id)
  )
    throw Error('Expected only parcel_id with a string Alameda print APN')
  let count = 0
  for (let year = 2019; year <= 2026; year++) {
    const url = roll(year)
    const name = 'roll' + year

    const response = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: {
        where: ["Print_Parcel='" + id + "'"],
        outFields: ['*'],
        returnGeometry: ['false'],
        f: ['json'],
      },
    })
    if (response.status !== 200) throw Error(name + ' HTTP ' + response.status)
    const data = response.json()
    if (
      data.error ||
      data.exceededTransferLimit ||
      !Array.isArray(data.features) ||
      data.features.some((f) => f.attributes?.Print_Parcel?.trim() !== id)
    )
      throw Error('Incomplete or mismatched ' + name)
    if (data.features.length > 1) throw Error('Ambiguous secured roll')
    count += data.features.length
    await tools.capture.save(name, response)
  }
  if (!count) throw Error('No annual assessments')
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
