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
async function acquireParcel({ input, params, tools }) {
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
