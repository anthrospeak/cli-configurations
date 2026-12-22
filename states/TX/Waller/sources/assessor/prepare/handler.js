// Waller County Appraisal District, Esri ArcGIS item a5986a1afdb24caab9a22a18be4d0cc5.
// https://www.esri.com/en-us/legal/overview
// Direct parcel lookup only. owner_tax_yr is the roll label. Exclude owner and mailing columns.
const url =
  'https://services3.arcgis.com/KKhSlBnH1Rm0YK62/arcgis/rest/services/WallerCADWebService/FeatureServer/0/query'
const fields =
  'prop_id,prop_id_text,county,situs_num,situs_street_prefx,situs_street,situs_street_sufix,situs_city,situs_state,situs_zip,legal_desc,legal_desc2,legal_desc3,legal_acreage,block,tract_or_lot,owner_tax_yr,land_val,imprv_val,market,Deed_Date,Number,Volume,Page'
const valid = (id) => typeof id === 'string' && /^(?!0+$)\d{1,10}$/.test(id)
const query = (id) => ({
  where: ['prop_id=' + id],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
})
function parcel(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return null
  const p = data.features[0]?.attributes
  const keys = fields.split(',')
  if (
    !p ||
    Object.keys(p).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(p, k)) ||
    !Number.isSafeInteger(p.prop_id) ||
    String(p.prop_id) !== id.replace(/^0+/, '') ||
    p.prop_id_text !== id ||
    typeof p.county !== 'string' ||
    p.county.trim() !== 'GWA'
  )
    return null
  return p
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
  const id = input?.[keys[0]]
  if (
    Array.isArray(input) ||
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !valid(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR')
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
  await tools.capture.save('parcel', response)
}
