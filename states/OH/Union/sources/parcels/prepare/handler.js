// City of Marysville — Union County Parcels. CAMANO is the fixed-width, compact form of the county APN.
const validPin = (id) => typeof id === 'string' && /^\d{2}-\d{7}\.\d{4}$/.test(id);
const compact = (id) => id.replace(/[-.]/g, '');
const capture = 'parcels';
const url =
  'https://services3.arcgis.com/ccRMrVzOSHBUG6X2/arcgis/rest/services/Union%20County%20Parcels/FeatureServer/0/query';
const fields =
  'CAMANO,Parcel,PropertyLo,PropertyAd,Property_1,Property_2,Property_3,Property_4,Property_5,Property_6,Property_7,Property_8,Property_9,Propert_10,Propert_11,PropertyBu,ClassCode,ClassNumbe,Legal1,Legal2,Legal3,Total_Acre,AppraisedM,AppraisedT,AppraisedI,AssessedMa,AssessedTa,AssessedIm';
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
    data.features[0].attributes.Parcel === compact(id) &&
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
