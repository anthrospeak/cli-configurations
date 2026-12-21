// NJ Office of Information Technology, Office of GIS (NJOGIS). Not for survey use.
const layer =
  'https://services2.arcgis.com/XVOqAjTOJ5P6ngMu/arcgis/rest/services/Parcels_Composite_NJ_WM/FeatureServer/0'
const fields = [
  'PAMS_PIN',
  'GIS_PIN',
  'PIN_NODUP',
  'PCL_MUN',
  'CD_CODE',
  'PCLBLOCK',
  'PCLLOT',
  'PCLQCODE',
  'COUNTY',
  'MUN_NAME',
  'PROP_LOC',
  'PROP_CLASS',
  'YR_CONSTR',
  'DWELL',
  'COMM_DWELL',
  'BLDG_DESC',
  'LAND_DESC',
  'CALC_ACRE',
  'LAST_YR_TX',
  'DEED_BOOK',
  'DEED_PAGE',
  'DEED_DATE',
]
const pin =
  /^08(?:0[1-9]|1\d|2[0-4])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/
const query = (id) => ({
  method: 'GET',
  url: layer + '/query',
  multiValueQueryString: {
    where: ["COUNTY='GLOUCESTER' AND PAMS_PIN='" + id + "'"],
    outFields: [fields.join(',')],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  },
})
const metadata = { method: 'GET', url: layer + '/metadata' }
function matchingParcel(data, id) {
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    return false
  const [district, block, lot, qual = ''] = id.split('_')
  const a = data.features[0]?.attributes
  return (
    a?.COUNTY === 'GLOUCESTER' &&
    a.PAMS_PIN === id &&
    a.GIS_PIN === id &&
    a.PIN_NODUP === id &&
    a.PCL_MUN === district &&
    a.CD_CODE === district &&
    a.PCLBLOCK === block &&
    a.PCLLOT === lot &&
    (a.PCLQCODE == null || typeof a.PCLQCODE === 'string') &&
    (a.PCLQCODE ?? '').trim() === qual &&
    fields.every((k) => Object.hasOwn(a, k)) &&
    Object.keys(a).every((k) => fields.includes(k))
  )
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
  const id = input?.[keys[0]]
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    typeof id !== 'string' ||
    !pin.test(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected one Gloucester PAMS PIN string')
  const parcel = await tools.http.request(query(id))
  if (parcel.status !== 200 || !matchingParcel(parcel.json(), id))
    throw Error('Expected one matching Gloucester parcel')
  const roll = await tools.http.request(metadata)
  if (
    roll.status !== 200 ||
    !roll
      .text()
      .includes(
        '<resTitle>Parcels and MOD-IV Composite of New Jersey, Web Mercator (3857)</resTitle>',
      )
  )
    throw Error('Missing MOD-IV metadata')
  await tools.capture.save('parcel', parcel)
  await tools.capture.save('roll', roll)
}
