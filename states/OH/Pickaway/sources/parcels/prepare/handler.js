// Pickaway County GIS, public parcel_joined polygons. Preserve the formatted APN.
const validPin = (id) => typeof id === 'string' && /^[A-Z]\d{2}-\d-\d{3}-\d{2}-\d{3}-\d{2}$/.test(id);
const capture = 'parcels';
const url =
  'https://services6.arcgis.com/FhJ42byMw3LmPYCN/arcgis/rest/services/parcel_joined/FeatureServer/0/query';
const fields = 'Parcel,Parcel2,PPAddress,PPAcres,PPClassCode,PPClassNumber,PPYearBuilt,PPLivingArea,PPSaleDate,PPLandValue,PPImprValue,PPTotalValue';
const query = (id) => ({
  where: ["Parcel='" + id + "'"],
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
    data.features[0]?.attributes?.Parcel === id &&
    data.features[0].attributes.Parcel2 === id.replace(/-/g, '') &&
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
