// Public Meriwether County Georgia parcel layer, June 2023 snapshot.
// Request only parcel, situs, valuation and release-control fields.
const url =
  'https://services9.arcgis.com/Xv8vRekQ4FVHSSIe/arcgis/rest/services/MeriwetherParcels/FeatureServer/0/query';
const fields = [
  'Parcel_No',
  'Map',
  'Block',
  'Parcel',
  'SubParcel',
  'acctstatus',
  'no_release',
  'house_no',
  'extension',
  'stdirect',
  'street_nam',
  'sttype',
  'quad',
  'unit',
  'zip',
  'legal_desc',
  'totalacres',
  'digclass',
  'subd_name',
  'subd_lot',
  'subd_blk',
  'zoningcode',
  'curr_val',
  'prev_val',
  'histyr1',
  'histval1',
  'histyr2',
  'histval2',
  'histyr3',
  'histval3',
  'a_value',
  'p_value',
  'fmvres',
  'fmvcom',
  'fmvacc',
];
const valid = (id) =>
  typeof id === 'string' &&
  /^(?![0 ]+$)[A-Z0-9]{1,7}(?: +[A-Z0-9]{1,7}){1,3}$/.test(id) &&
  id.length <= 25;
const query = (id) => ({
  where: ["Parcel_No='" + id + "'"],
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
    a?.Parcel_No === id &&
    a.no_release === 0 &&
    a.acctstatus === -1 &&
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
