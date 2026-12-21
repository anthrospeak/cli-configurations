// Blount GIS, assessor layer 10c32044f30448429f04e54c1f9c1441. Assessment reference only.
// STATE and ZIP have no verified situs role. Exclude them, all owner/mail fields and prices.
const url =
  'https://services3.arcgis.com/NIOS5f3vobGvnGtD/arcgis/rest/services/BlountParcels/FeatureServer/0/query'
const fields =
  'COUNTY_ID,COUNTY,GISLINK,GISLINK_1,JUR,PARID,PARCELID,TAXYR,ST_NUM,STREET,ADDRESS,PT,IMP,ZONING,CAMADEEDAC,CAMACALCAC,SUBDIV,BLOCK,LOT,BLDGS,STORIES,YRBLT,EFFYRBLT,SFLA,WATERSEWER,ELEC,GAS,LANDVAL,IMPVAL,APPRAISAL,SALEDATE,SALEYEAR,DEEDBKPG,V_SALEDATE,V_SALEYEAR,V_DEEDBKPG'
const valid = (id) =>
  typeof id === 'string' && /^005(?!000)\d{3}[ A-Z] [ A-Z] (?!00000)\d{5}$/.test(id)
const query = (id) => ({
  where: ["GISLINK = '" + id + "'"],
  outFields: [fields],
  returnGeometry: ['false'],
  resultRecordCount: ['2'],
  f: ['json'],
})
function parcel(d, id) {
  if (
    d?.error ||
    d?.exceededTransferLimit ||
    !Array.isArray(d?.features) ||
    d.features.length !== 1
  )
    return null
  const p = d.features[0]?.attributes
  const keys = fields.split(',')
  if (
    !p ||
    Object.keys(p).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(p, k)) ||
    p.COUNTY_ID !== 5 ||
    p.COUNTY !== 'BLOUNT' ||
    p.JUR !== '005' ||
    p.GISLINK !== id ||
    p.GISLINK_1 !== id ||
    p.PARID !== id.slice(3) + ' 000' ||
    !Number.isInteger(p.TAXYR) ||
    p.TAXYR < 1900 ||
    p.TAXYR > new Date().getUTCFullYear() + 1 ||
    p.PARCELID !== '005 ' + p.PARID + ' ' + p.TAXYR
  )
    return null
  return p
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
  const id = input?.[keys[0]]
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !valid(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_GISLINK')
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (response.status !== 200) throw Error('ASSESSOR_HTTP_FAILURE')
  let data
  try {
    data = response.json()
  } catch {
    throw Error('INVALID_ASSESSOR_JSON')
  }
  if (!parcel(data, id)) throw Error('INVALID_ASSESSOR_PARCEL')
  await tools.capture.save('cama', response)
}
