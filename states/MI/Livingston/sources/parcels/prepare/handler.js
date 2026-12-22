// Public regional subset credited to Livingston County IT/GIS. Only P_ fields describe the site.
const fields =
  'Long_PID,P_ADDR_F,P_ADDR,P_PREFIX,P_ROAD,P_CITY,P_STATE,P_ZIP,CLASS_DESC,ZONING,LEGAL,GIS_Acres,ASSESS_VAL,TAXABL_VAL,PRE_PCT'.split(
    ',',
  );
const isParcel = (id) =>
  typeof id === 'string' && /^\d{2}-\d{2}-\d{3}-\d{3}$/.test(id);
function request(id) {
  return {
    url: 'https://services2.arcgis.com/PrYwGqAi1wKjoFb1/arcgis/rest/services/Livingston_County_Parcels/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["Long_PID='" + id + "'"],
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
    row?.Long_PID === id &&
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
    throw Error('INVALID_LIVINGSTON_PARCEL');
  await tools.capture.save('parcels', reply);
}
