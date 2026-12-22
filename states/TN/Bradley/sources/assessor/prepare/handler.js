// Bradley GIS Parcel Query, public CAMA snapshot. Request only non-party fields.
const url =
  'https://services1.arcgis.com/Ev0M319ggvf3XvKr/arcgis/rest/services/Parcel_Query/FeatureServer/0/query'
const fields =
  'County_ID,ParcelID,GISKey,GISLINK,Map_1,Group1,Parcel_1,PI,SPI,AddrNum,AddrNumSuf,StName,FullAddr,LocationZip,PropType,ImprovedStatus,YearBuilt,BldSqFt,SubdName,SubdLot,SubdBlock,Zoning,CALC_ACRE,YearID,Tax_Year,LandValue,BldValue,YardItemValue,TotalValue,AssessValue,SaleDate'
// Only base interests. Keep leading zeroes and embedded spaces verbatim.
const valid = (id) =>
  typeof id === 'string' && /^(?!000)\d{3}[A-Z ] [A-Z ] (?!000\.00)\d{3}\.\d{2} 000$/.test(id)
const query = (id) => ({
  where: [`ParcelID='${id}'`],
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
  if (
    !p ||
    Object.keys(d.features[0]).length !== 1 ||
    !Array.isArray(d.fields) ||
    d.fields.length !== keys.length ||
    !keys.every((k) => d.fields.some((f) => f?.name === k)) ||
    Object.keys(p).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(p, k)) ||
    p.ParcelID !== id ||
    p.County_ID !== 6 ||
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
    throw Error('INVALID_PARCEL_ID')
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
