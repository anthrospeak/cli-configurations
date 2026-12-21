// City of Vernonia Land Use. Match exactly one whole account string.
// Comma-delimited lots cannot establish one parcel per account.
const valid = (id) => typeof id === 'string' && /^[0-9]{1,10}$/.test(id) && !/^0+$/.test(id);
const base = 'https://gis.vernonia-or.gov/server/rest/services/LandUse/Land_Use/MapServer/';
const fields = 'ACCOUNT_ID,TAXLOT_ID,RMV_LAND,RMV_IMPR,RMV_TOTAL,AV_LAND,AV_IMPR,AV_TOTAL';
function request(id) {
  return {
    url: base + '50' + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: ['ACCOUNT_ID=' + id],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return false;
  const a = data.features[0]?.attributes;
  if (
    typeof a?.TAXLOT_ID !== 'string' ||
    !/^[0-9A-Z]{8,25}$/.test(a.TAXLOT_ID) ||
    Object.keys(a).sort().join() !== fields.split(',').sort().join()
  )
    return false;
  // Layer 50 declares an integer. Compare its decimal text to the original
  // selector, never cast the selector or drop leading zeroes to force a match.
  return Number.isSafeInteger(a.ACCOUNT_ID) && String(a.ACCOUNT_ID) === id;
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
    name = 'values';
  const reply = await tools.http.request(request(id));
  if (reply.status !== 200 || !exact(reply.json(), id)) throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save(name, reply);
}
