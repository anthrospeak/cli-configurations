// Monroe County, Georgia. Public MGRC 911 Structure Point Map, layer 3,
// September 2022. Only request parcel, situs, status and valuation fields.
const url =
  'https://services1.arcgis.com/Ug5xGQbHsD8zuZzM/arcgis/rest/services/Monroe_County_911___Structure_Point_Map_WFL1/FeatureServer/3/query';
const fields = [
  'PARCELID',
  'PARCEL_NO',
  'MAP',
  'PARCEL',
  'ACCTSTATUS',
  'HOUSE_NO',
  'EXTENSION',
  'STDIRECT',
  'STREET_NAM',
  'STTYPE',
  'QUAD',
  'UNIT',
  'UNITTYPE',
  'ZIP',
  'LEGAL_DESC',
  'TOTALACRES',
  'DIGCLASS',
  'SUBD_NAME',
  'SUBD_LOT',
  'SUBD_BLK',
  'COUNTYZONING',
  'CURR_VAL',
  'PREV_VAL',
  'HISTYR1',
  'HISTVAL1',
  'HISTYR2',
  'HISTVAL2',
  'HISTYR3',
  'HISTVAL3',
  'A_VALUE',
  'P_VALUE',
  'FMVRES',
  'FMVCOM',
  'FMVACC',
];
const valid = (id) =>
  typeof id === 'string' &&
  /^(?![0 ]+$)(?:[A-Z]\d{2}|\d{3})[A-Z]? {0,4}\d{3}[A-Z0-9]{0,3}$/.test(id);
const query = (id) => ({
  where: ["PARCELID='" + id + "'"],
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
    a?.PARCELID === id &&
    a.PARCEL_NO === id &&
    typeof a.MAP === 'string' &&
    typeof a.PARCEL === 'string' &&
    a.MAP.padEnd(4, ' ') + a.PARCEL === id &&
    a.ACCTSTATUS === 'TRUE' &&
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
