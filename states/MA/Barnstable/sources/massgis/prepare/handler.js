// Bureau of Geographic Information (MassGIS), Commonwealth of Massachusetts,
// Executive Office of Technology and Security Services. Parcel maps are approximate.
const url =
  'https://services1.arcgis.com/hGdibHYSPO59RG1h/ArcGIS/rest/services/Massachusetts_Property_Tax_Parcels/FeatureServer/0/query';
const towns = {
  20: 'BARNSTABLE',
  36: 'BOURNE',
  41: 'BREWSTER',
  55: 'CHATHAM',
  75: 'DENNIS',
  86: 'EASTHAM',
  96: 'FALMOUTH',
  126: 'HARWICH',
  172: 'MASHPEE',
  224: 'ORLEANS',
  242: 'PROVINCETOWN',
  261: 'SANDWICH',
  300: 'TRURO',
  318: 'WELLFLEET',
  351: 'YARMOUTH',
};
const fields = [
  'LOC_ID',
  'PROP_ID',
  'TOWN_ID',
  'POLY_TYPE',
  'SITE_ADDR',
  'ADDR_NUM',
  'FULL_STR',
  'LOCATION',
  'CITY',
  'ZIP',
  'USE_CODE',
  'YEAR_BUILT',
  'UNITS',
  'ZONING',
  'STYLE',
  'STORIES',
  'LOT_SIZE',
  'LOT_UNITS',
  'FY',
  'BLDG_VAL',
  'LAND_VAL',
  'TOTAL_VAL',
  'LS_DATE',
  'LS_BOOK',
  'LS_PAGE',
];
function query(id) {
  if (typeof id !== 'string' || !/^(?:F_\d{6,7}_\d{7}|M_\d{6}_\d{6})$/.test(id)) return null;
  // Use the State Plane coordinates already encoded in LOC_ID to bound the
  // spatial index scan. Only exact, unique LOC_ID matches are admissible.
  const [unit, east, north] = id.split('_');
  const x = Number(east),
    y = Number(north);
  return {
    where: ["LOC_ID='" + id + "' AND TOWN_ID IN (" + Object.keys(towns).join(',') + ')'],
    geometry: [[x - 100, y - 100, x + 100, y + 100].join(',')],
    geometryType: ['esriGeometryEnvelope'],
    inSR: [unit === 'F' ? '2249' : '26986'],
    outFields: [fields.join(',')],
    returnGeometry: ['true'],
    outSR: ['4326'],
    resultRecordCount: ['2'],
    f: ['json'],
  };
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_SELECTOR');
  const filters = query(input[keys[0]]);
  if (!filters) throw Error('INVALID_MASSGIS_LOC_ID');
  const response = await tools.http.request({ method: 'GET', url, multiValueQueryString: filters });
  if (response.status !== 200) throw Error('MASSGIS_HTTP_' + response.status);
  await tools.capture.save('parcel', response);
}
