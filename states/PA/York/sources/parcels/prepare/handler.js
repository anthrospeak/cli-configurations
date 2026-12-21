// York County Assessment and YCPC open data. Illustration and demonstration only.
const validPin = (id) => typeof id === 'string' && /^[0-9]{2}[A-Z0-9]{11}$/.test(id);
const capture = 'parcels';
const url = 'https://arcweb1.ycpc.org/server/rest/services/OPEN_DATA/Parcels/FeatureServer/0/query';
const fields = [
  'PIDN', 'DISTRICT', 'BLOCK', 'MAP', 'PARCEL', 'PARCEL_MAJOR', 'PARCEL_MINOR',
  'SITE_ST_NO', 'SITE_ST_DIR', 'SITE_ST_NAME', 'SITE_ST_SUF', 'PROPADR',
  'CLASS', 'LUC', 'ACRES', 'STYLE', 'NUM_STORIE', 'YRBLT', 'RES_LIVING_AREA',
  'COMM_YEAR_BUILT', 'HEATSYS', 'FUEL', 'CLEAN_GREEN', 'APRLAND', 'APRBLDG',
  'APRTOTAL', 'SALEDT', 'DEED_BK', 'DEED_PG',
];
const query = (id) => ({
  where: ["PIDN='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function validResponse(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error && !data?.exceededTransferLimit &&
    data?.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    Array.isArray(data.features) && data.features.length === 1 &&
    a?.PIDN === id && a.DISTRICT === id.slice(0, 2) && a.BLOCK === id.slice(2, 5) &&
    a.MAP === id.slice(5, 7) && a.PARCEL === id.slice(7) &&
    a.PARCEL_MAJOR === id.slice(7, 11) && a.PARCEL_MINOR === id.slice(11) &&
    Object.keys(a).length === fields.length && fields.every((k) => Object.hasOwn(a, k))
  );
}
export async function fetch({ input, params, tools }) {
  const keys =
    input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : [];
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !validPin(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]];
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  });
  if (response.status !== 200 || !validResponse(response.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save(capture, response);
}
