// Hoke County GIS, Operational Layers / Parcels. Field labels are published in
// https://maps.hokecounty.org/maps/assets/config/features.json.
// CITY, STATE_OR_C and ZIP_CODE belong to the owner mailing template.
const fields =
  'TWN_PIN,PHY_ADDRES,STREET_NUM,STREET_NAM,NOTE_1,TOTAL_ACRE,COST_TOTAL,DEED_DATE,DEED_DATE2,DEED_BOOK,DEED_PAGE'.split(
    ',',
  );
const pin = (id) => typeof id === 'string' && /^(?!0{12}$)\d{12}$/.test(id);
function query(id) {
  return {
    method: 'GET',
    url: 'https://maps.hokecounty.org/server/rest/services/OperationalLayers/MapServer/6/query',
    multiValueQueryString: {
      where: ["TWN_PIN='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.TWN_PIN === id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
export async function fetch({ input, params, tools }) {
  const keys = input && typeof input === 'object' ? Object.keys(input) : [];
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !pin(input[keys[0]]) ||
    Object.keys(params || {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]];
  const response = await tools.http.request(query(id));
  if (response.status !== 200) throw Error('HOKE_GIS_HTTP_ERROR');
  if (!exact(response.json(), id)) throw Error('EXPECTED_ONE_HOKE_PARCEL');
  await tools.capture.save('parcel', response);
}
