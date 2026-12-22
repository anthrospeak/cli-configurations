// Address_Parcels layer 0 is a parcel-keyed situs point, not a boundary.
const url =
  'https://services.arcgis.com/V4Y8xIvXuYJiVZwF/arcgis/rest/services/Address_Parcels/FeatureServer/0/query';
const fields = [
  'Tax_Number',
  'PARCEL_NO',
  'HOUSE_NUM',
  'HOUSE_NO',
  'EXTENSION',
  'STDIRECT',
  'PRE',
  'STREET_NAM',
  'STTYPE',
  'POST',
  'Unit_Number',
  'UNIT_TYPE',
  'TOWN',
  'STATE',
  'ZIP',
  'ZONINGCODE',
  'LEGAL_DESC',
];
const valid = (id) => typeof id === 'string' && /^(?![0 ]+$)\d{4}[A-Z ]\d{6}[A-Z]?$/.test(id);
const query = (id) => ({
  where: ["Tax_Number='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function exact(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    valid(id) &&
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.Tax_Number === id &&
    a.PARCEL_NO === id &&
    fields.every((k) => Object.hasOwn(a, k)) &&
    Object.keys(a).every((k) => fields.includes(k))
  );
}
export async function fetch({ input, params, tools }) {
  const keys =
    input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : [];
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !valid(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]];
  const reply = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(id) });
  if (reply.status !== 200) throw Error('PARCEL_SERVICE_HTTP_' + reply.status);
  if (!exact(reply.json(), id)) throw Error('INVALID_OR_UNAVAILABLE_PARCEL');
  await tools.capture.save('parcel', reply);
}
