// MassGIS (Bureau of Geographic Information), Commonwealth of Massachusetts EOTSS.
const url = 'https://services1.arcgis.com/hGdibHYSPO59RG1h/ArcGIS/rest/services/Massachusetts_Property_Tax_Parcels/FeatureServer/0/query'
const towns = [3, 16, 27, 72, 76, 88, 94, 95, 102, 167, 201, 211, 218, 245, 247, 265, 273, 292, 293, 334]
const fields = 'LOC_ID,TOWN_ID,PROP_ID,NO_MATCH,USE_CODE,SITE_ADDR,ADDR_NUM,FULL_STR,LOCATION,CITY,ZIP,YEAR_BUILT,UNITS,ZONING,STYLE,STORIES,LOT_SIZE,LOT_UNITS,FY,TOTAL_VAL,BLDG_VAL,LAND_VAL,LS_DATE,LS_BOOK,LS_PAGE'

function query(id) {
  // M_ keys encode Massachusetts Mainland meters. Use the spatial index
  // to bound the search, but accept only the exact LOC_ID in Bristol.
  if (typeof id !== 'string' || !/^M_\d{6}_\d{6}$/.test(id)) return null
  const [, x, y] = id.split('_')
  return {
    where: ["TOWN_ID IN (" + towns.join(',') + ") AND LOC_ID='" + id + "'"],
    geometry: [x + ',' + y], inSR: ['26986'], geometryType: ['esriGeometryPoint'],
    distance: ['500'], units: ['esriSRUnit_Meter'],
    outFields: [fields], returnGeometry: ['true'], outSR: ['4326'], f: ['json'],
  }
}

function matches(data, id) {
  // A stacked polygon can describe multiple separate assessments.
  const a = data?.features?.[0]?.attributes
  return !data?.error && !data?.exceededTransferLimit &&
    Array.isArray(data?.features) && data.features.length === 1 &&
    a?.LOC_ID === id && towns.includes(a.TOWN_ID) && a.NO_MATCH === 'N' &&
    typeof a.PROP_ID === 'string' && a.PROP_ID.trim().length > 0 &&
    Object.keys(a).every(key => fields.split(',').includes(key))
}

export async function fetch({ input, params, tools }) {
  const keys = input && typeof input === 'object' ? Object.keys(input) : []
  if (keys.length !== 1 || !['parcel_id', 'request_identifier'].includes(keys[0]) ||
      Object.keys(params || {}).length) throw Error('INVALID_SELECTOR')
  const id = input[keys[0]]
  const multiValueQueryString = query(id)
  if (!multiValueQueryString) throw Error('INVALID_LOC_ID')
  const response = await tools.http.request({ url, method: 'GET', multiValueQueryString })
  if (response.status !== 200) throw Error('MASSGIS_HTTP_ERROR')
  if (!matches(response.json(), id)) throw Error('EXPECTED_ONE_MATCHED_BRISTOL_ASSESSMENT')
  await tools.capture.save('assessment', response)
}
