// Rockland SWIS_SBL_ID: SWIS, section, subsection, block, lot, sublot,
// suffix. Restrict to reversible numeric print keys with no suffix.
function key(id) {
  const match =
    typeof id === 'string' && /^(39\d{4})(\d{3})0(\d{2})(\d{4})(\d{3})(\d{3})0000$/.exec(id)
  if (!match) return null
  const [, swis, section, subsection, b, l, s] = match
  const unpad = (x) => x.replace(/^0+(?=\d)/, '')
  const block = unpad(b)
  const lot = unpad(l) + (s === '000' ? '' : '.' + unpad(s))
  const print = unpad(section) + '.' + subsection + '-' + block + '-' + lot
  return { swis, print, block, lot }
}

const url =
  'https://nysgeohub.ny.gov/arcgis/rest/services/Parcels/NYS_Tax_Parcel_Centroid_Points/FeatureServer/0/query'
const fields = [
  'SWIS',
  'SWIS_SBL_ID',
  'SBL',
  'PRINT_KEY',
  'SWIS_PRINT_KEY_ID',
  'COUNTY_NAME',
  'MUNI_NAME',
  'PARCEL_ADDR',
  'LOC_ST_NBR',
  'LOC_STREET',
  'LOC_UNIT',
  'LOC_ZIP',
  'PROP_CLASS',
  'ROLL_YR',
  'LAND_AV',
  'TOTAL_AV',
  'FULL_MARKET_VAL',
  'ACRES',
  'FRONT',
  'DEPTH',
  'SQ_FT',
  'SQFT_LIVING',
  'YR_BLT',
  'BLDG_STYLE_DESC',
  'HEAT_TYPE_DESC',
  'FUEL_TYPE_DESC',
  'DUP_GEO',
  'SCHOOL_NAME',
  'CITYTOWN_NAME',
]
function query(id) {
  return {
    f: ['json'],
    where: ["COUNTY_NAME='Rockland' AND SWIS_SBL_ID='" + id + "'"],
    outFields: [fields.join(',')],
    outSR: ['4326'],
    resultRecordCount: ['2'],
  }
}
function matches(data, id) {
  const a = data?.features?.[0]?.attributes
  const { swis, print } = key(id)
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    data.geometryType === 'esriGeometryPoint' &&
    data.spatialReference?.wkid === 4326 &&
    Array.isArray(data.fields) &&
    data.fields.every((f) => fields.includes(f?.name)) &&
    a?.SWIS_SBL_ID === id &&
    a.SWIS === swis &&
    a.SBL === id.slice(6) &&
    a.PRINT_KEY === print &&
    a.SWIS_PRINT_KEY_ID === swis + print &&
    a.COUNTY_NAME === 'Rockland' &&
    Object.keys(a).every((k) => fields.includes(k)) &&
    fields.every((k) => Object.hasOwn(a, k))
  )
}

export async function fetch({ input, params, tools }) {
  const keys = input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : []
  const id =
    keys.length === 1 && ['parcel_id', 'request_identifier'].includes(keys[0]) && input[keys[0]]
  if (!key(id) || Object.keys(params || {}).length) throw Error('INVALID_PARCEL_SELECTOR')
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: query(id),
  })
  if (response.status !== 200 || !matches(response.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE')
  await tools.capture.save('assessment', response)
}
