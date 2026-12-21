const service =
  'https://maps2.dcgis.dc.gov/dcgis/rest/services/DCGIS_DATA/Property_and_Land_WebMercator/FeatureServer/'
const ssl = /^[A-Z0-9 ]{8}\d{4}$/
function parcel(body, id, allowEmpty = false) {
  if (
    !ssl.test(id) ||
    !/[1-9]/.test(id) ||
    body.error ||
    body.exceededTransferLimit ||
    !Array.isArray(body.features) ||
    body.features.length > 1
  )
    throw Error('Invalid or ambiguous DC lot')
  if (!body.features.length && allowEmpty) return null
  const row = body.features[0]?.attributes
  if (
    !row ||
    row.SSL !== id ||
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID <= 0 ||
    (row.DELCODE && row.DELCODE !== 'N')
  )
    throw Error('Missing, inactive or conflicting parcel')
  return row
}

// Follow only this feature's own relationship in the District's Property and Land service.
function children(body, root) {
  const groups = body.relatedRecordGroups
  if (body.error || body.exceededTransferLimit || !Array.isArray(groups) || groups.length > 1)
    throw Error('Invalid related page')
  if (!groups.length) return []
  const group = groups[0]
  if (
    group.objectId !== root.OBJECTID ||
    group.exceededTransferLimit ||
    !Array.isArray(group.relatedRecords)
  )
    throw Error('Wrong or incomplete feature relationship')
  const ids = new Set()
  for (const { attributes: a } of group.relatedRecords) {
    if (
      a.SSL !== root.SSL ||
      !Number.isSafeInteger(a.OBJECTID) ||
      a.OBJECTID <= 0 ||
      ids.has(a.OBJECTID)
    )
      throw Error('Conflicting related lot or row ID')
    ids.add(a.OBJECTID)
  }
  return group.relatedRecords
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    typeof input.parcel_id !== 'string' ||
    !ssl.test(input.parcel_id) ||
    !/[1-9]/.test(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only a fixed-width DC parcel_id (SSL)')
  const id = input.parcel_id
  async function request(path, query) {
    const r = await tools.http.request({
      method: 'GET',
      url: service + path,
      multiValueQueryString: { f: ['json'], returnGeometry: ['false'], outFields: ['*'], ...query },
    })
    if (r.status !== 200) throw Error('District lot HTTP ' + r.status)
    return r
  }
  const lookup = (layer) => request(layer + '/query', { where: ["SSL='" + id + "'"] })

  const response = await lookup(40)
  let root = parcel(response.json(), id, true)
  await tools.capture.save('lot', response)
  // Condominium lots have their own feature class and dedicated situs and sales relationships.
  const condo = !root
  if (condo) {
    const unit = await lookup(52)
    root = parcel(unit.json(), id)
    await tools.capture.save('unit', unit)
  }
  async function page(name, relation) {
    const r = await request((condo ? '52' : '40') + '/queryRelatedRecords', {
      objectIds: [String(root.OBJECTID)],
      relationshipId: [relation],
    })
    const rows = children(r.json(), root)
    if (name === 'premise' && rows.length !== 1) throw Error('Condo premise missing or ambiguous')
    await tools.capture.save(name, r)
  }
  if (condo) await page('premise', '38')
  await page('history', condo ? '37' : '9')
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
