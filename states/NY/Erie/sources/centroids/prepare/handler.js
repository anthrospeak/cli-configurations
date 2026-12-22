// NYS ITS Erie parcel centroid
const url =
  'https://nysgeohub.ny.gov/arcgis/rest/services/Parcels/NYS_Tax_Parcel_Centroid_Points/FeatureServer/0/query'
const fields =
  'COUNTY_NAME,MUNI_NAME,SWIS,SBL,SWIS_SBL_ID,SWIS_PRINT_KEY_ID,PRINT_KEY,PARCEL_ADDR,LOC_STREET,LOC_ST_NBR,LOC_UNIT,LOC_ZIP,CITYTOWN_NAME,CITYTOWN_SWIS,PROP_CLASS,ROLL_YR,YR_BLT,SQFT_LIVING,FRONT,DEPTH,ACRES,SQ_FT,LAND_AV,TOTAL_AV,FULL_MARKET_VAL,BOOK,PAGE,SCHOOL_NAME'
const valid = (id) => typeof id === 'string' && /^14\d{24}$/.test(id)

function query(id) {
  return {
    where: ["COUNTY_NAME='Erie' AND SWIS_SBL_ID='" + id + "'"],
    outFields: [fields],
    outSR: ['4326'],
    f: ['json'],
    resultRecordCount: ['2'],
  }
}
function exact(data, id) {
  if (data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features)) return false
  const rows = data.features.map((row) => row?.attributes)
  return (
    valid(id) &&
    Array.isArray(rows) &&
    rows.length <= 1 &&
    rows.every(
      (a) =>
        a &&
        Object.keys(a).every((k) => fields.split(',').includes(k)) &&
        a.SWIS_SBL_ID === id &&
        a.COUNTY_NAME === 'Erie' &&
        a.SWIS === id.slice(0, 6) &&
        a.SBL === id.slice(6) &&
        a.SWIS_PRINT_KEY_ID === a.SWIS + a.PRINT_KEY,
    )
  )
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
    .sort()
    .join(',')
  const id = input?.request_identifier ?? input?.parcel_id
  if (keys !== 'request_identifier' && keys !== 'parcel_id') throw Error('INVALID_PARCEL_SELECTOR')

  if (!valid(id) || Object.keys(params ?? {}).length) throw Error('INVALID_PARCEL_SELECTOR')
  const reply = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(id) })
  if (reply.status !== 200 || !exact(reply.json(), id)) throw Error('INVALID_SOURCE_RESPONSE')
  await tools.capture.save('record', reply)
}
