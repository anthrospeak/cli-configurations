// Valencia County Assessor parcel map. UPC is a text key beyond safe integer precision.
const url =
  'https://services9.arcgis.com/1W1HM6U4efbQ7mKR/arcgis/rest/services/ValenciaCo12.15.26/FeatureServer/0/query';
const fields = [
  'UPC',
  'Situs',
  'LegalSumma',
  'Subdivisio',
  'Lot',
  'Block',
  'LANDASD',
  'IMPASD',
  'TOTASD',
  'TOTEXMT',
  'NETASD',
];
const valid = (id) =>
  typeof id === 'string' && /^(?!0{19}$)[0-9]{19}$/.test(id);
function request(id) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["UPC='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.UPC === id &&
    Object.keys(a).length === fields.length &&
    fields.every((key) => Object.hasOwn(a, key))
  );
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  const id = input?.request_identifier ?? input?.parcel_id;
  if (
    Object.keys(params ?? {}).length ||
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !valid(id)
  )
    throw Error('EXPECTED_ONE_UPC');
  const response = await tools.http.request(request(id));
  if (response.status !== 200) throw Error('ASSESSOR_HTTP_FAILURE');
  if (!exact(response.json(), id)) throw Error('INVALID_ASSESSOR_RESPONSE');
  await tools.capture.save('parcel', response);
}
