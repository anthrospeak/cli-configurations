// Wisconsin State Cartographer's Office / DOA-WLIP V12 via Esri ArcGIS.
// https://www.sco.wisc.edu/parcels/data/ • https://www.esri.com/en-us/legal/terms/web-site-service
const url =
  'https://services3.arcgis.com/n6uYoouQZW75n5WI/arcgis/rest/services/Wisconsin_Statewide_Parcels_DB/FeatureServer/0/query'
const fields =
  'CONAME,PARCELFIPS,STATE,STATEID,PARCELID,SITEADRESS,SITEADRESS_STAND,ADDNUMPREFIX,ADDNUM,ADDNUMSUFFIX,PREFIX,STREETNAME,STREETTYPE,SUFFIX,UNITTYPE,UNITID,PLACENAME,ZIPCODE,ZIP4,LONGITUDE,LATITUDE,DEEDACRES,PROPCLASS,TAXROLLYEAR,LNDVALUE,IMPVALUE,CNTASSDVALUE,ESTFMKVALUE,NETPRPTA,GRSPRPTA'
const valid = (id) => typeof id === 'string' && /^\d{10}$/.test(id) && id !== '0000000000'
function query(id) {
  return {
    where: ["CONAME='MILWAUKEE' AND PARCELID='" + id + "'"],
    outFields: [fields],
    returnGeometry: ['false'],
    resultRecordCount: ['2'],
    f: ['json'],
  }
}
function parcel(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return null
  const a = data.features[0]?.attributes
  if (
    a?.PARCELID !== id ||
    a.STATEID !== '079' + id ||
    a.STATE !== 'WI' ||
    a.CONAME !== 'MILWAUKEE' ||
    a.PARCELFIPS !== '079' ||
    Object.keys(a).sort().join() !== fields.split(',').sort().join()
  )
    return null
  return a
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {}),
    id = input?.[keys[0]]
  if (
    Array.isArray(input) ||
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !valid(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_MILWAUKEE_APN')
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  if (response.status !== 200) throw Error('PARCEL_HTTP_ERROR')
  if (!parcel(response.json(), id)) throw Error('INVALID_MILWAUKEE_PARCEL')
  await tools.capture.save('parcel', response)
}
