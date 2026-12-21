// Kalamazoo County's public 2025 tax roll view, layer 11. No mailing or owner fields.
const fields =
  'PELNUMBER,PCOMBINED,PSSNUMBER,PDRESSDIR,PSSSTREET,PDRESSAPT,PRESSCITY,PESSSTATE,PDRESSZIP,PRTYCLSTXT,legaldesc,Acres,SAR1_MBOR,prv_mbor,TAX,prv_tax,P_PERCENT'.split(
    ',',
  );
const isParcel = (id) =>
  typeof id === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9 .-]{0,58}[A-Za-z0-9]$/.test(id);

function request(id) {
  return {
    url: 'https://services3.arcgis.com/RGltUbqpl4h9E3Qh/arcgis/rest/services/Parcels_2025_view/FeatureServer/11/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["PELNUMBER='" + id + "'"],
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
    row?.PELNUMBER === id &&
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
    throw Error('INVALID_KALAMAZOO_PARCEL');
  await tools.capture.save('parcels', reply);
}
