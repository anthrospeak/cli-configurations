// Porter County GIS, Property Parcel. Only property and assessment columns.
const url = 'https://services6.arcgis.com/TQ2Al5QIvv4tMBL7/arcgis/rest/services/Property_Parcel/FeatureServer/0/query';
const fields = [
  'PIN', 'FormatPIN', 'PropAdres1', 'PropAdres2', 'PropCity', 'PropState',
  'PropZIP', 'PropClass', 'Acreage', 'Legal', 'LandAsmt', 'ImprovAsmt',
];
const valid = id => typeof id === 'string' && /^64-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id);
const query = id => ({
  where: ["FormatPIN='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  f: ['json'],
});

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  if (Array.isArray(input) || keys.length !== 1 ||
      !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      Object.keys(params ?? {}).length || !valid(input[keys[0]]))
    throw Error('INVALID_PORTER_PARCEL_SELECTOR');
  const response = await tools.http.request({
    method: 'GET', url, multiValueQueryString: query(input[keys[0]]),
  });
  if (response.status !== 200) throw Error('PARCEL_HTTP_' + response.status);
  await tools.capture.save('parcel', response);
}
