// Madison County Ohio Engineer parcels joined to Auditor records by the publisher.
const validPin = (id) => typeof id === 'string' && /^\d{2}-\d{5}\.\d{3}$/.test(id);
const capture = 'parcels';
const url =
  'https://services8.arcgis.com/HCOT30BFUWvevW8A/arcgis/rest/services/Parcels_Engineer/FeatureServer/13/query';
const fields =
  'TAXPIN,PPAddress,Number,PreDirecti,Street,StreetSuff,PostDirect,UnitDesign,Unit,City,State,ZipCode,Legal_Desc,ACREAGE,LOT,XFER_DATE';
const query = (id) => ({
  where: ["TAXPIN='" + id + "'"],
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
    data.features[0]?.attributes?.TAXPIN === id &&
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
