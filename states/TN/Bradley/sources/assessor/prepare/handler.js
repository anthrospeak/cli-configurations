// Bradley GIS Parcel Query, public CAMA snapshot. Request only non-party fields.
const url =
  'https://services1.arcgis.com/Ev0M319ggvf3XvKr/arcgis/rest/services/Parcel_Query/FeatureServer/0/query'
const fields =
  'AccountNum,County_ID,ParcelID,GISKey,GISLINK,Map_1,Group1,Parcel_1,PI,SPI,AddrNum,AddrNumSuf,StName,FullAddr,LocCityCounty,LocationZip,PropType,ImprovedStatus,YearBuilt,BldSqFt,SubdName,SubdLot,SubdBlock,Zoning,CALC_ACRE,YearID,Tax_Year,LandValue,BldValue,YardItemValue,TotalValue,AssessValue,SaleDate,DeedRef'
const valid = (id) =>
  typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id) && (id.length < 10 || id <= '2147483647')
const query = (id) => ({
  where: ['AccountNum=' + id],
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
  const p = d.features[0]?.attributes,
    keys = fields.split(',')
  // AccountNum is an ArcGIS integer. Compare its exact decimal spelling to the seed string.
  if (
    !p ||
    Object.keys(p).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(p, k)) ||
    !Number.isSafeInteger(p.AccountNum) ||
    String(p.AccountNum) !== id ||
    p.County_ID !== 6
  )
    return null
  // Only unambiguous base interests. Keep the assessor ParcelID verbatim across publications.
  if (
    typeof p.ParcelID !== 'string' ||
    !/^(?!000)\d{3}[A-Z ] [A-Z ] (?!000\.00)\d{3}\.\d{2} 000$/.test(p.ParcelID) ||
    p.SPI !== '000' ||
    p.PI !== '' ||
    p.GISKey !== p.ParcelID.slice(0, -4) ||
    p.GISKey !== p.Map_1 + ' ' + p.Group1 + ' ' + p.Parcel_1 ||
    p.GISLINK !== '006' + p.GISKey.replace('.', '')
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
    throw Error('INVALID_ACCOUNT')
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
