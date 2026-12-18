const url =
  'https://gisprod10.co.fresno.ca.us/server/rest/services/FC_PARCEL_SELECT/MapServer/0/query'
// Request parcel and situs fields only. Exclude owner and correspondence columns.
const fields =
  'OBJECTID,APN,SOURCE_LAYER,ASSESS_IMP_VAL,ASSESS_LAND_VAL,HOMEOWNER_EXEMP,LOT_AREA,PERS_PROP_VAL,TAX_AREA_CODE,TOTAL_ASSESSED_VALUE,WORD_DESCRIPTION,RECORDING_DATE,INSTRUMENT_NUMBER,CONTRACT_NUMBER,CONTRACT_YEAR,NON_RENEWAL_YEAR,USE_HIGH_BEST,USE_PRIMARY,USE_SECONDARY,ADDRESS_FRACTION,ADDRESS_NUMBER,ADDRESS_UNIT,STREET_DIRECTION,STREET_NAME,STREET_POST_DIRECTION,STREET_TYPE,ADDRESS_STATUS,STREET_NO_NAME,SITEADDRESS1,SITEADDRESS2,LATITUDE,LONGITUDE,CONTRACT_TYPE,CONTRACT_ACRES'
function query(id) {
  return {
    where: ["APN='" + id + "'"],
    outFields: [fields],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Missing, ambiguous or incomplete Fresno parcel')
  const row = data.features[0].attributes
  if (row?.APN !== id || row.SOURCE_LAYER !== 'PARCELS') throw Error('Fresno parcel mismatch')
  if (
    row.ADDRESS_STATUS !== 'ACTIVE' ||
    !row.SITEADDRESS1?.trim() ||
    !row.SITEADDRESS2?.trim() ||
    !row.ADDRESS_NUMBER ||
    !row.STREET_NAME?.trim()
  )
    throw Error('No active parcel situs')
  return row
}
export async function fetch({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    typeof id !== 'string' ||
    !/^(?!00000000)\d{8}[A-Z]{0,2}$/.test(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only a Fresno parcel_id string')
  const res = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(id) })
  if (res.status !== 200) throw Error('Fresno parcel HTTP ' + res.status)
  parcel(res.json(), id)
  await tools.capture.save('parcel', res)
}
