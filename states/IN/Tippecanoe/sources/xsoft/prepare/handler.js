// Tippecanoe County Assessor Hub. Num is the formatted state parcel number.
// The separate numeric Parcel_ID exceeds JavaScript's safe integer range.
const url =
  'https://services5.arcgis.com/iQpWpOwgM71J6wag/arcgis/rest/services/XSOFT_SALES_POINTS/FeatureServer/0/query';
const fields = [
  'Num',
  'StreetAddress',
  'City',
  'State',
  'Zip',
  'PropertyClassNum',
  'LegalDesc',
  'Lat',
  'Long',
  'YrConst',
  'AssessmentYear',
  'LandValue',
  'ImprovValue',
  'TotalValue',
  'SDFid',
  'Sale_Date',
];
const valid = (id) =>
  typeof id === 'string' && /^79-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id);
const query = (id) => ({
  where: ["Num='" + id + "'"],
  outFields: [fields.join(',')],
  orderByFields: ['Sale_Date ASC,SDFid ASC'],
  returnGeometry: ['false'],
  f: ['json'],
});
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !valid(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_TIPPECANOE_PARCEL_SELECTOR');
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: query(input[keys[0]]),
  });
  if (response.status !== 200) throw Error('XSOFT_HTTP_' + response.status);
  await tools.capture.save('assessment', response);
}
