// Leavenworth County GIS, Parcel_Boundaries layer 0. Only request site and parcel facts.
const capture = 'parcel';
const url =
  'https://services9.arcgis.com/YvdlPN5z971EmeG3/arcgis/rest/services/Parcel_Boundaries/FeatureServer/0/query';
const fields =
  'PID,FULL_PID,Secured,SiteAddr,ACRES,LBCS,SUB_NM,SubBlock,SubLot,SubLotRange,Section,Township,Range,LOT,BLOCK';
const validPin = (id) => typeof id === 'string' && /^(?!0+$)\d{16}$/.test(id);
const query = (id) => ({
  where: ["PID='" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function validResponse(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    data?.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    Array.isArray(data.features) &&
    data.features.length === 1 &&
    a?.PID === id &&
    typeof a.FULL_PID === 'string' &&
    /^052-\d{3}-\d{2}-\d-\d{2}-\d{2}-\d{3}\.\d{2}-\d$/.test(a.FULL_PID) &&
    a.FULL_PID.slice(4).replace(/[-.]/g, '') === id &&
    a.Secured === 'False' &&
    fields.split(',').every((k) => Object.hasOwn(a, k)) &&
    Object.keys(a).length === fields.split(',').length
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
