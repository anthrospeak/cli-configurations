// Sandoval County Assessor's Office, SCMapping. Reference use only.
const layer =
  'https://services3.arcgis.com/CkhxOCyQmitz4nLa/arcgis/rest/services/Sandoval_County_Parcels/FeatureServer/0/query';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ');
function row(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one parcel');
  const a = data.features[0].attributes;
  if (
    !/^[1-9]\d{12}$/.test(id) ||
    a.Parcel_ID !== id ||
    (clean(a.TEXT_STRIN) && clean(a.TEXT_STRIN) !== id)
  )
    throw Error('Parcel mismatch');
  return a;
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length ||
    typeof input.parcel_id !== 'string' ||
    !/^[1-9]\d{12}$/.test(input.parcel_id)
  )
    throw Error('Expected only parcel_id as text');
  const id = input.parcel_id;
  const response = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: {
      where: ["Parcel_ID='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  });
  if (response.status !== 200) throw Error('Parcel service HTTP ' + response.status);
  row(response.json(), id);
  await tools.capture.save('parcel', response);
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
