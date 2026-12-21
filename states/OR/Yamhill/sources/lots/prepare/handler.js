// City of Newberg's Yamhill County Taxlots. Interior spaces belong to the map/lot key.
const valid = (id) =>
  typeof id === 'string' && /^[A-Z0-9][A-Z0-9 ]{5,30}[A-Z0-9]$/.test(id) && /[1-9]/.test(id);
const fields = 'MapTaxlot,SITUS1,SITUS2,SITUSCITY,SITUSZIP,SALEDATE,Shape.STArea()';
function request(id) {
  return {
    url: 'https://portal.newbergoregon.gov/server/rest/services/OpenGOV_Service/MapServer/8/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["MapTaxlot='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  const rows = data?.features;
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(rows) ||
    rows.length !== 1
  )
    return false;
  const a = rows[0]?.attributes;
  return a?.MapTaxlot === id && Object.keys(a).sort().join() === fields.split(',').sort().join();
}
export async function fetch({ input, params, tools }) {
  const keys =
    input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : [];
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !valid(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]],
    name = 'lots';
  const reply = await tools.http.request(request(id));
  if (reply.status !== 200 || !exact(reply.json(), id)) throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save(name, reply);
}
