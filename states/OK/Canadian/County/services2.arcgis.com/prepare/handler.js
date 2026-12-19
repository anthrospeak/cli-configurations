// Canadian County Assessor, Parcel Data (External), public item 7bbc6322290241a891f237dc43ed16bd.
const url =
  'https://services2.arcgis.com/0NjdXxmJp53hZWPd/arcgis/rest/services/ParcelDataService_2_view/FeatureServer/3/query';
const valid = (id) =>
  typeof id === 'string' && /^[0-9]{6}-[A-Z0-9]{6}-[A-Z0-9]{6}$/.test(id) && /[1-9A-Z]/.test(id);
const query = (id) => ({
  where: ["parcel_id='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});
function record(data, id) {
  // A geographic parcel ID is not necessarily unique in the assessor's data.
  const a = data?.features?.[0]?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.parcel_id !== id ||
    !/^\d{9}$/.test(a.account) ||
    typeof a.account !== 'string' ||
    typeof a.situs !== 'string' ||
    !/^[1-9]\d*[A-Z]?\s+\S/i.test(a.situs.trim())
  )
    throw Error('Missing, ambiguous or conflicting Canadian County parcel or situs');
  return a;
}

export async function fetch({ input, params, tools }) {
  const id = input?.parcel_id;
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Only a Canadian County parcel_id string is accepted');
  const response = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(id) });
  if (response.status !== 200) throw Error('Canadian parcel service HTTP ' + response.status);
  record(response.json(), id);
  await tools.capture.save('parcel', response);
}
