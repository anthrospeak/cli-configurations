// MassGIS L3_ASSESS. LOC_ID can identify multiple assessment rows for condos.
const service =
  'https://arcgisserver.digital.mass.gov/arcgisserver/rest/services/AGOL/MassachusettsPropertyTaxParcels/FeatureServer/'
const towns = [
  2, 10, 12, 14, 19, 23, 26, 31, 37, 48, 49, 51, 56, 67, 79, 81, 93, 100, 115,
  136, 139, 141, 155, 157, 158, 160, 165, 170, 174, 176, 178, 198, 207, 213,
  232, 246, 269, 270, 274, 284, 286, 288, 295, 299, 301, 305, 308, 314, 315,
  330, 333, 342, 344, 347,
]
const scope = 'TOWN_ID IN (' + towns.join(',') + ')'
const clean = (s) =>
  s == null ? '' : String(s).trim().toUpperCase().replace(/\s+/g, ' ')
const locId = (id) =>
  typeof id === 'string' && /^[FM]_\d{5,7}_\d{6,8}$/.test(id)
// MA_PROP_ID is MassGIS's unique assessor record key, including individual units.
const validId = (id) =>
  locId(id) ||
  (typeof id === 'string' &&
    /^M[0-9]{3}_[A-Z0-9][A-Z0-9 ._/-]{0,29}$/.test(id) &&
    id === id.trim() &&
    towns.includes(Number(id.slice(1, 4))))
function parcelQuery(id) {
  if (!validId(id)) throw Error('Expected MassGIS LOC_ID or MA_PROP_ID')
  return {
    where: [
      scope + ' AND ' + (locId(id) ? 'LOC_ID' : 'MA_PROP_ID') + "='" + id + "'",
    ],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Invalid or incomplete MassGIS reply')
  return data.features
}
function assessment(data, id) {
  const features = rows(data)
  if (features.length !== 1)
    throw Error('Expected one Middlesex assessment, including unit')
  const a = features[0].attributes
  if (
    !locId(a.LOC_ID) ||
    (locId(id) ? a.LOC_ID : a.MA_PROP_ID) !== id ||
    !towns.includes(a.TOWN_ID) ||
    !Number.isSafeInteger(a.OBJECTID) ||
    !clean(a.PROP_ID) ||
    !Number.isSafeInteger(a.FY) ||
    a.FY < 1900 ||
    a.FY > 2100 ||
    clean(a.MA_PROP_ID) !==
      'M' + String(a.TOWN_ID).padStart(3, '0') + '_' + clean(a.PROP_ID)
  )
    throw Error('Conflicting Middlesex assessment identifiers')
  return a
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id is supported')
  async function query(name, layer, filters, check) {
    const reply = await tools.http.request({
      url: service + layer + '/query',
      method: 'GET',
      multiValueQueryString: filters,
    })
    if (reply.status !== 200) throw Error('MassGIS HTTP ' + reply.status)
    const result = check(reply.json())
    await tools.capture.save(name, reply)
    return result
  }
  const id = input.parcel_id
  const a = await query('source', 4, parcelQuery(id), (data) =>
    assessment(data, id),
  )
}
