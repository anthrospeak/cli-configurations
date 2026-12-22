function check(ok, message) {
  if (!ok) throw Error(message)
}
// SWIS + SBL is the statewide parcel key. Keep every zero.
function key(id) {
  check(typeof id === 'string' && /^31\d{24}$/.test(id), 'Invalid SWIS/SBL')
  return { swis: id.slice(0, 6), sbl: id.slice(6) }
}
// NYS ITS Geospatial Services. Each point carries its own assessment roll year.
const url =
  'https://nysgeohub.ny.gov/arcgis/rest/services/Parcels/NYS_Tax_Parcel_Centroid_Points/FeatureServer/0/query'
// Ask the publisher for only the fields used as evidence. Do not capture owner
// identities, mail addresses, exemption applications or unrelated columns.
const fields = [
  'ACRES',
  'CITYTOWN_NAME',
  'CITYTOWN_SWIS',
  'COUNTY_NAME',
  'DEPTH',
  'DUP_GEO',
  'FRONT',
  'FULL_MARKET_VAL',
  'LAND_AV',
  'LOC_STREET',
  'LOC_ST_NBR',
  'LOC_UNIT',
  'LOC_ZIP',
  'MUNI_NAME',
  'PARCEL_ADDR',
  'PRINT_KEY',
  'PROP_CLASS',
  'ROLL_YR',
  'SBL',
  'SCHOOL_CODE',
  'SCHOOL_NAME',
  'SQFT_LIVING',
  'SQ_FT',
  'SWIS',
  'SWIS_PRINT_KEY_ID',
  'SWIS_SBL_ID',
  'TOTAL_AV',
  'YR_BLT',
]
function query(id) {
  key(id)
  return {
    f: ['json'],
    where: ["COUNTY_NAME='Onondaga' AND SWIS_SBL_ID='" + id + "'"],
    outFields: [fields.join(',')],
    outSR: ['4326'],
    resultRecordCount: ['2'],
  }
}
export async function fetch({ input, params, tools }) {
  const names = Object.keys(input || {})
  check(
    !Object.keys(params || {}).length &&
      names.length === 1 &&
      ['parcel_id', 'request_identifier'].includes(names[0]),
    'INVALID_PARCEL_SELECTOR',
  )
  const id = input[names[0]]
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  check(response.status === 200, 'ASSESSMENT_HTTP_ERROR')
  const data = response.json()
  check(
    data &&
      !data.error &&
      !data.exceededTransferLimit &&
      Array.isArray(data.features) &&
      data.features.length === 1,
    'INCOMPLETE_PARCEL_RESPONSE',
  )
  const row = data.features[0]?.attributes
  check(
    row &&
      Object.keys(row).every((k) => fields.includes(k)) &&
      row.COUNTY_NAME === 'Onondaga' &&
      row.SWIS_SBL_ID === id &&
      row.SWIS === id.slice(0, 6) &&
      row.SBL === id.slice(6),
    'INVALID_PARCEL_RESPONSE',
  )
  await tools.capture.save('assessment', response)
}
