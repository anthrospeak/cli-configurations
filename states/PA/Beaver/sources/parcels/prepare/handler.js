// Beaver County GIS, Parcels_Tyler. The compact PIN is the county seed key.
const validPin = (id) => typeof id === 'string' && /^\d{9}[A-Z0-9]{3}$/.test(id);
const capture = 'parcels';
const url =
  'https://services7.arcgis.com/l2BIXyqwNP1AZou5/arcgis/rest/services/Parcels_Tyler/FeatureServer/0/query';
const fields = 'STF,COF,PIN,Parcel_ID,Location_Number,Location_Street,Year_Built,Landuse,Total_Acres,Assessment_Year,Ratio,Land_Value,Building_Value,Total_Value,Land_Mark_Value,Building_Mark_Value,Total_Mark_Value,Sale_Date,Book,Page';
const query = (id) => ({
  where: ["PIN='" + id + "'"],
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
    a?.STF === '42' && a.COF === '007' &&
    a.PIN === id &&
    a.Parcel_ID === id.slice(0, 2) + '-' + id.slice(2, 5) + '-' + id.slice(5, 9) + '.' + id.slice(9) &&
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
