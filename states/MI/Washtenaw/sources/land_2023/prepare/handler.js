// Pittsfield Charter Township, Washtenaw County. The space in the PIN is significant.
const fields =
  'PIN,PROP_STREET,PROP_CITY,PROP_STATE,PROP_ZIP,TAX_YEAR,ASSESSED_VALUE,PARCEL,SALE_DATE,LAND_VALUE'.split(
    ',',
  );
const isParcel = (id) =>
  typeof id === 'string' && /^L -12-[0-9]{2}-[0-9]{3}-[0-9]{3}$/.test(id);
function request(id) {
  return {
    url: 'https://services1.arcgis.com/ZyuQAFDZ3HsELH0k/arcgis/rest/services/LandValueData_2023/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["PIN='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['false'],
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
    row?.PIN === id &&
    (row.PARCEL == null || row.PARCEL === id) &&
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
    throw Error('INVALID_PITTSFIELD_PARCEL');
  await tools.capture.save('land', reply);
}
