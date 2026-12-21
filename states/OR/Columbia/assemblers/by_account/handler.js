// City of Vernonia Land Use. Match exactly one whole account string.
// Comma-delimited lots cannot establish one parcel per account.
const valid = (id) => typeof id === 'string' && /^[0-9]{1,10}$/.test(id) && !/^0+$/.test(id);
const base = 'https://gis.vernonia-or.gov/server/rest/services/LandUse/Land_Use/MapServer/';
const fields = {
  lots: 'ACCOUNT_IDS,TAXLOT_ID,ADDRESS,ACRES,SQ_FEET',
  values: 'ACCOUNT_ID,TAXLOT_ID,RMV_LAND,RMV_IMPR,RMV_TOTAL,AV_LAND,AV_IMPR,AV_TOTAL',
};
function request(name, id) {
  const lots = name === 'lots';
  return {
    url: base + (lots ? '40' : '50') + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [lots ? "ACCOUNT_IDS='" + id + "'" : 'ACCOUNT_ID=' + id],
      outFields: [fields[name]],
      returnGeometry: [String(lots)],
      ...(lots ? { outSR: ['4326'] } : {}),
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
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
    Object.keys(a).sort().join() !== fields[name].split(',').sort().join()
  )
    return false;
  // Layer 50 declares an integer. Compare its decimal text to the original
  // selector, never cast the selector or drop leading zeroes to force a match.
  return name === 'lots'
    ? a.ACCOUNT_IDS === id
    : Number.isSafeInteger(a.ACCOUNT_ID) && String(a.ACCOUNT_ID) === id;
}
function sameRequest(actual, expected) {
  if (!expected?.multiValueQueryString) return false;
  const q = actual?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    Object.keys(actual).length === 3 &&
    actual.json == null &&
    actual.headers == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}

export async function assemble({ sources, tools, emit }) {
  function index(name) {
    const rows = new Map();
    for (const input of sources[name]) {
      const [c] = input.captures;
      const where = c?.request?.multiValueQueryString?.where?.[0];
      const id =
        input.request_identifier ??
        (name === 'lots' ? /^ACCOUNT_IDS='([0-9]+)'$/ : /^ACCOUNT_ID=([0-9]+)$/).exec(where)?.[1];
      if (
        input.captures.length !== 1 ||
        c?.name !== name ||
        !valid(id) ||
        rows.has(id) ||
        (input.parcel != null && input.parcel.parcel_identifier !== id) ||
        !sameRequest(c.request, request(name, id))
      )
        throw Error('INVALID_SOURCE_KEY');
      const data = JSON.parse(tools.readText(c));
      if (!exact(name, data, id)) throw Error('INVALID_SOURCE_ROW');
      rows.set(id, { capture: c, lot: data.features[0].attributes.TAXLOT_ID });
    }
    return rows;
  }
  const lots = index('lots'),
    values = index('values');
  if (lots.size !== values.size || [...lots].some(([id, row]) => row.lot !== values.get(id)?.lot))
    throw Error('ACCOUNT_OR_TAXLOT_MISMATCH');
  for (const [id, row] of lots)
    await emit({
      record_key: id,
      parcel: { parcel_identifier: id },
      captures: [
        { from: row.capture, name: 'lots' },
        { from: values.get(id).capture, name: 'values' },
      ],
    });
}
