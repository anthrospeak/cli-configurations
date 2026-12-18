// Jefferson PVA's New_AllParcels snapshot, published under Commercial Parcels.
// The actual class is recorded per parcel, independently of the item title.
const url =
  'https://services1.arcgis.com/79kfd2K6fskCAkyg/arcgis/rest/services/New_AllParcels/FeatureServer/0/query';
const valid = (id) =>
  typeof id === 'string' && /^(?!0{12}$)\d{3}[A-Z0-9]{9}$/.test(id);
const query = (id) => ({
  f: ['json'],
  where: ["ParcelID='" + id + "'"],
  outFields: ['*'],
  outSR: ['4326'],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
});
function select(data, id) {
  const f = data.features?.[0],
    a = f?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.ParcelID !== id ||
    typeof a.Address !== 'string' ||
    !/^\s*[1-9]\d*[A-Z]?\s+\S/i.test(a.Address) ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    !f.geometry?.rings?.length
  )
    throw Error('Missing or ambiguous Jefferson PVA parcel');
  return f;
}
export async function fetch({ input, params, tools }) {
  const id = input?.parcel_id;
  if (
    !valid(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only a Jefferson parcel_id');
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  });
  if (response.status !== 200)
    throw Error('PVA parcel HTTP ' + response.status);
  select(response.json(), id);
  await tools.capture.save('parcel', response);
}
