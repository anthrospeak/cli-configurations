const county =
  'https://services1.arcgis.com/2AGLxyiJoNiVHKwq/arcgis/rest/services/'
async function acquireParcel({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{10}$/.test(input.parcel_id) ||
    /^0+$/.test(input.parcel_id)
  )
    throw Error('Expected only a ten digit York parcel_id')
  const id = input.parcel_id
  async function query(name, layer, where, extra = {}) {
    const params = {
      f: 'json',
      where,
      outFields: '*',
      returnGeometry: 'false',
      ...extra,
    }
    const response = await tools.http.request({
      method: 'GET',
      url: layer + '/FeatureServer/0/query',
      multiValueQueryString: Object.fromEntries(
        Object.entries(params).map(([k, v]) => [k, [v]]),
      ),
    })
    if (response.status !== 200) throw Error(name + ' HTTP ' + response.status)
    const data = response.json()
    if (
      data.error ||
      data.exceededTransferLimit ||
      !Array.isArray(data.features)
    )
      throw Error(
        'Invalid or truncated ' + name + ' query ' + JSON.stringify(data.error),
      )
    if (
      name !== 'parcels' &&
      data.features.some(
        ({ attributes: r }) =>
          (r.PropertyID ?? r.propertyid ?? r.Propertyid) !== p.AprAccNum ||
          (r.ParcelID != null && r.ParcelID !== id),
      )
    )
      throw Error('Mismatched ' + name)
    await tools.capture.save(name, response)
    return data.features
  }
  const parcels = await query(
    'parcels',
    county + 'Parcels',
    "TAXMAPID='" + id + "'",
    { returnGeometry: 'true', outSR: '4326' },
  )
  const parcel = one(parcels, 'parcel')

  const p = parcel.attributes
  if (
    p.TAXMAPID !== id ||
    p.ParcelID !== id ||
    !Number.isSafeInteger(p.AprAccNum) ||
    p.AprAccNum <= 0 ||
    !p.PropertyAddress?.trim()
  )
    throw Error('Mismatched parcel or missing York situs')
  for (const table of [
    'PropMain',
    'Ownership',
    'Land',
    'Buildings',
    'BuildingSketchArea',
    'Sfyi',
    'DeedHistory',
  ])
    await query(
      table.toLowerCase(),
      county + 'Patriot_YCGIS_' + table,
      'PropertyID=' + p.AprAccNum,
    )
}

function one(rows, label) {
  if (rows.length !== 1) throw Error('Expected one ' + label)
  return rows[0]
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
