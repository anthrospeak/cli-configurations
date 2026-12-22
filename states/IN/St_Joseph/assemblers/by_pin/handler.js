const localPin = (id) =>
  typeof id === 'string' && /^\d{3}-\d{4}-\d{4,6}$/.test(id);
const stateId = (id) =>
  typeof id === 'string' &&
  /^71-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id);
const layers = {
  parcels: [
    'Parcel_Civic/FeatureServer/0',
    'PARCELSTAT',
    'PARCELSTAT,PARCELID,PROP_ADDR,PROP_CITY,PROP_STATE,PROP_ZIP,POINT_X,POINT_Y,LEGALDESCR,CLASSCODE,YEAR_BUILT,ACREAGE,PTaxPayYr,PastTNetTa,TaxPayYr,TnetTax',
  ],
  transfers: [
    'Parcel_Trans_History_gdb/FeatureServer/1',
    'tax_bill_id',
    'tax_bill_id,pxfer_date,status',
  ],
};
const valid = (name, id) => (name === 'parcels' ? stateId(id) : localPin(id));
function request(name, id) {
  const [path, key, fields] = layers[name];
  return {
    url:
      'https://services.arcgis.com/OjftlhRHkAABcyiF/arcgis/rest/services/' +
      path +
      '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: [String(name === 'parcels')],
      ...(name === 'parcels'
        ? { outSR: ['4326'], resultRecordCount: ['2'] }
        : { orderByFields: ['pxfer_date ASC'] }),
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (
    !valid(name, id) ||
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
      (name !== 'parcels' || localPin(a.PARCELID))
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
    Object.keys(actual).length === 3 &&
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

// The transfer table has no instrument ID. Only a unique dated row can
// identify a transfer. January 1, 1900 is a recurring placeholder.
function transferDates(data) {
  const dates = new Map();
  for (const [index, { attributes: a }] of data.features.entries()) {
    const t = a.pxfer_date;
    if (
      a.status !== 'A' ||
      !Number.isSafeInteger(t) ||
      t % 86400000 !== 0 ||
      t < Date.UTC(1900, 0, 1) ||
      t > Date.now()
    )
      return null;
    if (t === Date.UTC(1900, 0, 1)) continue;
    const day = new Date(t).toISOString().slice(0, 10);
    if (dates.has(day)) return null;
    dates.set(day, index);
  }
  return dates;
}

// Match the local PIN in the civic parcel to the tax bill key. Neither
// source fetch depends on the other. Preserve the state ID as property key.
export async function assemble({ sources, tools, emit }) {
  function index(name) {
    const result = new Map();
    const seen = new Set();
    for (const input of sources[name]) {
      const [c] = input.captures;
      const where = c?.request?.multiValueQueryString?.where?.[0];
      const id =
        input.request_identifier ??
        /^(?:PARCELSTAT|tax_bill_id)='([0-9.-]+)'$/.exec(where)?.[1];
      if (
        input.captures.length !== 1 ||
        c.name !== name ||
        !valid(name, id) ||
        seen.has(id) ||
        (input.parcel != null && input.parcel.parcel_identifier !== id) ||
        !sameRequest(c.request, request(name, id))
      )
        throw Error('INVALID_LAYER_REQUEST');
      const data = JSON.parse(tools.readText(c));
      if (!exact(name, data, id)) throw Error('INVALID_LAYER_EVIDENCE');
      const pin =
        name === 'parcels' ? data.features[0].attributes.PARCELID : id;
      if (result.has(pin)) throw Error('AMBIGUOUS_PIN');
      seen.add(id);
      result.set(pin, { id, c, data });
    }
    return result;
  }
  const parcels = index('parcels'),
    transfers = index('transfers');
  if (
    parcels.size !== transfers.size ||
    [...parcels.keys()].some((pin) => !transfers.has(pin))
  )
    throw Error('UNMATCHED_PIN');
  // Sales History has a single property-to-sale edge per graph.
  for (const [pin, { id, c }] of parcels) {
    const t = transfers.get(pin),
      dates = transferDates(t.data);
    if (!dates) throw Error('AMBIGUOUS_OR_INVALID_TRANSFER');
    for (const date of dates.size ? dates.keys() : ['']) {
      await emit({
        record_key: date ? id + '_' + date : id,
        parcel: { parcel_identifier: id },
        captures: [
          { from: c, name: 'parcels' },
          { from: t.c, name: 'transfers' },
        ],
      });
    }
  }
}
