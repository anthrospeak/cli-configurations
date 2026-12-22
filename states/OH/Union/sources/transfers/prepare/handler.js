// Union County — Parcel Live (May 2023 snapshot). CAMANO is the fixed-width, compact form of the county APN.
const validPin = (id) => typeof id === 'string' && /^\d{2}-\d{7}\.\d{4}$/.test(id);
const compact = (id) => id.replace(/[-.]/g, '');
const capture = 'transfers';
const url =
  'https://services8.arcgis.com/j17GeHltWTMGRCBN/arcgis/rest/services/Parcel_Live/FeatureServer/0/query';
const fields = 'CAMANO,Address,houseNumber,StreetName,city,state,zip,ZipCode,SaleDate';
const query = (id) => ({
  where: ["CAMANO='" + compact(id) + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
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
    data.features[0]?.attributes?.CAMANO === compact(id) &&
    Object.keys(data.features[0].attributes).length === fields.split(',').length &&
    fields.split(',').every((k) => Object.hasOwn(data.features[0].attributes, k))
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
