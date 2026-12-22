// City of Dalton, GA, Parcels layer. The city, state and ZIP fields are
// grouped with mailing data. Use only the structured situs components.
const url =
  'https://services7.arcgis.com/POtw9JZ8E63Yf33x/arcgis/rest/services/City_of_Dalton_WFL1/FeatureServer/7/query';
const fields = [
  'PARCEL_FUL', 'house_no', 'extension', 'stdirect', 'street_nam',
  'sttype', 'unit', 'totalacres', 'legal_desc', 'Zoning',
];
const valid = (id) =>
  typeof id === 'string' && /^(?!00-000-00-000$)\d{2}-\d{3}-\d{2}-\d{3}$/.test(id);
const query = (id) => ({
  where: ["PARCEL_FUL='" + id + "'"],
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
    a?.PARCEL_FUL === id &&
    data.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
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
