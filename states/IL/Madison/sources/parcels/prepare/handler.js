const validPin = (id) =>
  typeof id === 'string' && /^(?!00)\d{2}-\d-\d{2}-\d{2}-\d{2}-\d{3}-\d{3}(?:\.\d{3})?$/.test(id);
// GIS Open Data © 2026 Madison County, Illinois GIS Department, CC BY 4.0.
// https://www.arcgis.com/home/item.html?id=1bd63878b0194f85862cf55d69759db6
// https://creativecommons.org/licenses/by/4.0/ — projected boundary and selected site fields.
const capture = 'parcels';
const url =
  'https://services.arcgis.com/Z0kKj2K728ngqqrp/arcgis/rest/services/County_Parcels/FeatureServer/12/query';
const fields = 'PIN,NUM,NUM_SUFF,ST_PRE,ST_NAME,ST_TYPE,ST_POST,CITY,STATE,ZIP,SQFT,ACRES';
const query = (id) => ({
  where: ["PIN='" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function validResponse(data, id) {
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    data?.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    Array.isArray(data.features) &&
    data.features.length === 1 &&
    data.features[0]?.attributes?.PIN === id &&
    Object.keys(data.features[0].attributes).sort().join() === fields.split(',').sort().join()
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
