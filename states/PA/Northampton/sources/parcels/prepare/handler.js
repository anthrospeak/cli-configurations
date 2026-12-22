// City of Bethlehem's Northampton County GIS layer joins assessment by CAMA_ID.
// PARCEL_ID is the seed key. Its interior spaces are significant.
const validPin = (id) =>
  typeof id === 'string' && id === id.trim() && /^[A-Z0-9][A-Z0-9 .-]{0,17}$/.test(id);
const capture = 'parcels';
const url =
  'https://services2.arcgis.com/NlbUAihbvA50xxJw/arcgis/rest/services/Northampton_Parcels/FeatureServer/0/query';
const fields =
  'PARCEL_ID,CAMA_ID,LOCATION,ASMT_ACREA,YEAR_BUILT,RES_YEAR_B,COM_YEAR_B,LAND_ASSES,BUILDING_A,TOTAL_ASSE,SALE_DATE,DEED';
const query = (id) => ({
  where: ["PARCEL_ID='" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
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
    a?.PARCEL_ID === id &&
    typeof a.CAMA_ID === 'string' &&
    a.CAMA_ID.slice(0, 18) === id.padEnd(18) &&
    /^\d{4}$/.test(a.CAMA_ID.slice(18)) &&
    Object.keys(a).sort().join() === fields.split(',').sort().join()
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
