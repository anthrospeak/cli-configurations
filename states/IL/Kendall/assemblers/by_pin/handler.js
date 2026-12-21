const valid = (id) =>
  typeof id === 'string' && /^(?!00)\d{2}-\d{2}-\d{3}-\d{3}$/.test(id);
const layers = {
  parcels: [
    'Current_Cadastral_Features/FeatureServer/1',
    'pin',
    'pin,pin_dashless,site_address,site_csz,legal,zoning,gross_acres,gis_acres,total_assessed,non_farm_land,farm_land,non_farm_building,farm_building,tax_billed',
  ],
  transfers: [
    'Parcel_Sales/FeatureServer/0',
    'property_key',
    'property_key,sale_date,document_number,sale_type',
  ],
};
function request(name, id) {
  const [path, key, fields] = layers[name];
  return {
    url:
      'https://maps.co.kendall.il.us/server/rest/services/Hosted/' +
      path +
      '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: [String(name === 'parcels')],
      ...(name === 'parcels'
        ? { outSR: ['4326'], resultRecordCount: ['2'] }
        : { orderByFields: ['sale_date ASC,document_number ASC'] }),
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
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.[key] === id &&
      Object.keys(a).sort().join() === fields.split(',').sort().join() &&
      (name !== 'parcels' || a.pin_dashless === id.replaceAll('-', ''))
    );
  });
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

// All sales rows must belong to the PIN in the request. An empty response
// still carries its query identity so the transform can skip it explicitly.
export async function assemble({ sources, tools, emit }) {
  function index(name) {
    const result = new Map();
    for (const input of sources[name]) {
      const [c] = input.captures;
      // CLI may omit request_identifier for a parcel_id selector. The
      // complete captured query is validated below, including its exact PIN.
      const where = c?.request?.multiValueQueryString?.where?.[0];
      const id =
        input.request_identifier ??
        /^(?:pin|property_key)='([0-9-]+)'$/.exec(where)?.[1];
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
  const parcels = index('parcels'),
    transfers = index('transfers');
  if (
    parcels.size !== transfers.size ||
    [...parcels.keys()].some((id) => !transfers.has(id))
  )
    throw Error('UNMATCHED_PIN');
  // Sales History permits one transfer per property graph. Fan out by
  // instrument, keeping the complete source archives in every record.
  for (const [id, parcel] of parcels) {
    const features = JSON.parse(tools.readText(transfers.get(id))).features;
    const keys = new Set();
    for (const f of features) {
      const doc = f.attributes.document_number;
      if (
        typeof doc !== 'string' ||
        !/^[A-Za-z0-9-]+$/.test(doc) ||
        keys.has(doc)
      )
        throw Error('INVALID_DOCUMENT_NUMBER');
      keys.add(doc);
    }
    if (!keys.size) keys.add('');
    for (const doc of keys)
      await emit({
        record_key: doc ? id + '_' + doc : id,
        parcel: { parcel_identifier: id },
        captures: [
          { from: parcel, name: 'parcels' },
          { from: transfers.get(id), name: 'transfers' },
        ],
      });
  }
}
