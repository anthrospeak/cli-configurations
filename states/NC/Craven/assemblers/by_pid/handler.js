// The six-character map segment includes significant spaces.
const valid = (id) =>
  typeof id === 'string' &&
  /^[1-9]-[A-Z0-9][A-Z0-9 -]{5}-[A-Z0-9][A-Z0-9-]{0,7}$/.test(id);
const layers = {
  parcels: [
    '19',
    'PID',
    'PID,FULLADD,PASTNU,PASTDR,PASTNA,PASTAB,LEGDES,PACREA,PAZONE,totval,totlnd,totbld',
  ],
  roll: [
    '17',
    'PID',
    'PID,TaxYear,TaxRoll_IsActive,RealValue,MarketValue,BuildingAndObxfValue,RealExclusionValue,PersonalValue,CountyAmountBilled,CityAmountBilled',
  ],
  transfers: ['15', 'STPRIO', 'STPRIO,STBOOK,STPAGE,SALE_DATE,SALE_TYPE'],
};

function request(name, id) {
  const [layer, key, fields] = layers[name];
  return {
    url:
      'https://gis.cravencountync.gov/arcgis/rest/services/mMaps/Property/MapServer/' +
      layer +
      '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: [String(name === 'parcels')],
      ...(name === 'parcels'
        ? { outSR: ['4326'], resultRecordCount: ['2'] }
        : {
            orderByFields: [
              name === 'roll'
                ? 'TaxYear DESC'
                : 'SALE_DATE ASC,STBOOK ASC,STPAGE ASC',
            ],
          }),
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features)
  )
    return false;
  const [, key, fields] = layers[name];
  if (name === 'parcels' && data.features.length !== 1) return false;
  return data.features.every(
    (f) =>
      f?.attributes?.[key] === id &&
      Object.keys(f.attributes).sort().join() ===
        fields.split(',').sort().join(),
  );
}
function sameRequest(actual, expected) {
  if (!expected?.multiValueQueryString) return false;
  const q = actual?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    actual.body == null &&
    actual.json == null &&
    actual.headers == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) =>
        Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}

function documentKey(a) {
  if (
    ![a.STBOOK, a.STPAGE].every(
      (x) =>
        typeof x === 'string' && /^[A-Z0-9-]{1,20}$/.test(x) && !/^0+$/.test(x),
    )
  )
    return null;
  return a.STBOOK + '_' + a.STPAGE;
}
export async function assemble({ sources, tools, emit }) {
  function index(name) {
    const result = new Map();
    for (const input of sources[name]) {
      const [c] = input.captures;
      // CLI may omit request_identifier for a parcel_id selector. The
      // complete captured query is validated below, including its exact PID.
      const where = c?.request?.multiValueQueryString?.where?.[0];
      const id =
        input.request_identifier ??
        /^(?:PID|STPRIO)='([A-Z0-9 -]+)'$/.exec(where)?.[1];
      if (
        input.captures.length !== 1 ||
        c.name !== name ||
        !valid(id) ||
        result.has(id) ||
        (input.parcel != null && input.parcel.parcel_identifier !== id) ||
        !sameRequest(c.request, request(name, id)) ||
        !exact(name, JSON.parse(tools.readText(c)), id)
      )
        throw Error('INVALID_LAYER_EVIDENCE');
      result.set(id, c);
    }
    return result;
  }

  const parcels = index('parcels');
  const other = sources.roll ? 'roll' : 'transfers';
  const rows = index(other);
  if (
    !parcels.size ||
    rows.size !== parcels.size ||
    [...parcels.keys()].some((k) => !rows.has(k))
  )
    throw Error('UNMATCHED_PID');
  for (const [id, p] of parcels) {
    const c = rows.get(id);
    // One graph per conveyance. Keep both complete, unmodified responses.
    const keys = new Set();
    if (other === 'transfers')
      for (const row of JSON.parse(tools.readText(c)).features) {
        const doc = documentKey(row.attributes);
        if (!doc || keys.has(doc)) throw Error('INVALID_DEED_REFERENCE');
        keys.add(doc);
      }
    if (!keys.size) keys.add('');
    for (const k of keys)
      await emit({
        record_key: k ? id + '_' + k : id,
        parcel: { parcel_identifier: id },
        captures: [
          { from: p, name: 'parcels' },
          { from: c, name: other },
        ],
      });
  }
}
