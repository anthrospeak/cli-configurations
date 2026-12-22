// Ingham County Drain Office, fixed 2026 parcel layer. Request situs fields only for address.
const fields =
  'PARCELNUM,PROPADDRNU,PROPADDRDI,PROPSTREET,UNITORAPT,PROPCITY,PROPSTATE,PROPZIP,PropAddress,PROPCLASS,TOTALACRES,MBORSEV,MBORTAX_0,HOMESTEAD'.split(
    ',',
  );
const isParcel = (id) =>
  typeof id === 'string' && /^33-\d{2}-\d{2}-\d{2}-\d{3}-\d{3}$/.test(id);

function request(id) {
  return {
    url: 'https://services3.arcgis.com/ySzhFSJfYeginRjx/arcgis/rest/services/Ingham_Parcels_2026/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["PARCELNUM='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  const row = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    row?.PARCELNUM === id &&
    Object.keys(row).length === fields.length &&
    fields.every((k) => Object.hasOwn(row, k))
  );
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !isParcel(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]];
  const reply = await tools.http.request(request(id));
  if (reply.status !== 200 || !exact(reply.json(), id))
    throw Error('INVALID_INGHAM_PARCEL');
  await tools.capture.save('parcels', reply);
}
