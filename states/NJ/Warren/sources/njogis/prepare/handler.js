// NJ Office of Information Technology, Office of GIS (NJOGIS), Warren County
// and NJ Division of Taxation. Parcel/MOD-IV composite for reference, not survey use.
const layer =
  'https://services2.arcgis.com/XVOqAjTOJ5P6ngMu/arcgis/rest/services/Parcels_Composite_NJ_WM/FeatureServer/0'
const url = layer + '/query'
const roll = { method: 'GET', url: layer + '/metadata' }
// PROP_LOC is situs. All ZIP and postal fields describe the owner.
// The composite cannot establish parcel allocation of deed consideration.
const fields =
  'PAMS_PIN,GIS_PIN,PIN_NODUP,PCL_MUN,CD_CODE,PCLBLOCK,PCLLOT,PCLQCODE,COUNTY,MUN_NAME,PROP_LOC,PROP_CLASS,YR_CONSTR,DWELL,COMM_DWELL,BLDG_DESC,LAND_DESC,CALC_ACRE,LAND_VAL,IMPRVT_VAL,NET_VALUE,LAST_YR_TX,DEED_DATE,DEED_BOOK,DEED_PAGE'
function request(id) {
  return {
    method: 'GET',
    url,
    multiValueQueryString: {
      where: ["COUNTY='WARREN' AND PAMS_PIN='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
const valid = (id) =>
  typeof id === 'string' &&
  id.trim() === id &&
  /^21(?:0[1-9]|1[0-79]|2[0-3])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
    id,
  )
function exact(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return false
  const a = data.features[0]?.attributes
  const [district, block, lot, qualifier = ''] = id.split('_')
  return (
    a?.COUNTY === 'WARREN' &&
    Object.keys(a).length === fields.split(',').length &&
    fields.split(',').every((k) => Object.hasOwn(a, k)) &&
    a.PAMS_PIN === id &&
    a.GIS_PIN === id &&
    a.PIN_NODUP === id &&
    a.PCL_MUN === district &&
    a.CD_CODE === district &&
    a.PCLBLOCK === block &&
    a.PCLLOT === lot &&
    (a.PCLQCODE == null || typeof a.PCLQCODE === 'string') &&
    (a.PCLQCODE ?? '').trim() === qualifier
  )
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !valid(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR')
  const id = input[keys[0]]
  const parcel = await tools.http.request(request(id))
  if (parcel.status !== 200 || !exact(parcel.json(), id)) throw Error('INVALID_PARCEL_RESPONSE')
  const metadata = await tools.http.request(roll)
  if (
    metadata.status !== 200 ||
    !metadata
      .text()
      .includes(
        '<resTitle>Parcels and MOD-IV Composite of New Jersey, Web Mercator (3857)</resTitle>',
      )
  )
    throw Error('INVALID_ROLL_METADATA')
  await tools.capture.save('parcel', parcel)
  await tools.capture.save('roll', metadata)
}
