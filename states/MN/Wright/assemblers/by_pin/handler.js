const valid = (id) => typeof id === 'string' && /^(?!0{12})\d{12}$/.test(id);
// Wright County GIS. Omit owner, taxpayer and mailing fields. MapIt provides
// no verified parcel-level allocation for transaction prices.
const layers = {
  parcels: [
    'Parcels_Wright_County/FeatureServer/0',
    'PID',
    'PID,County,County_Code,SYS_DATE,PHYSADDR,PHYSCITY,PHYSZIP,TDTDNM,LEGAL,PLDESC,APTOWN,APRANG,BLOCKNBR,LOTNBR,TPCLS1_DSC,PAR_LUC,YR_BUILT,CalculatedArea,TPYEAR,ASMT_YR,EMV,HMST_DSC1,SALE_DATE',
  ],
  transfers: [
    'Sales_MapIt_Wright/FeatureServer/0',
    'PARID',
    'PARID,SALEDT,PropAddressFull,INSTRTYP',
  ],
};
function request(name, id) {
  const [path, key, fields] = layers[name];
  return {
    url: 'https://services2.arcgis.com/CiQCvRGImIxsaFnM/arcgis/rest/services/' + path + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: [String(name === 'parcels')],
      ...(name === 'parcels'
        ? { outSR: ['4326'], resultRecordCount: ['2'] }
        : { orderByFields: ['SALEDT ASC,INSTRTYP ASC'] }),
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (!valid(id) || data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features))
    return false;
  const [, key, fields] = layers[name];
  if (name === 'parcels' && data.features.length !== 1) return false;
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.[key] === id &&
      Object.keys(a).sort().join() === fields.split(',').sort().join() &&
      (name !== 'parcels' || (a.County_Code === '27171' && a.County === 'WRIGHT_COUNTY'))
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
    actual.json == null &&
    actual.headers == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}

function day(t) {
  if (!Number.isSafeInteger(t) || t % 86400000 !== 0 || t < Date.UTC(1800, 0, 1) || t > Date.now())
    return null;
  return new Date(t).toISOString().slice(0, 10);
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
      const id = input.request_identifier ?? /^(?:PID|PARID)='([0-9-]+)'$/.exec(where)?.[1];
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
  if (parcels.size !== transfers.size || [...parcels.keys()].some((id) => !transfers.has(id)))
    throw Error('UNMATCHED_PIN');

  // One Sales History graph per distinct day. Reject ambiguous same-day
  // transfers rather than conflate them. Preserve both full source responses.
  for (const [id, parcel] of parcels) {
    const sales = transfers.get(id);
    const days = new Set();
    for (const f of JSON.parse(tools.readText(sales)).features) {
      const date = day(f.attributes.SALEDT);
      if (!date || days.has(date)) throw Error('AMBIGUOUS_TRANSFER_DATE');
      days.add(date);
    }
    if (!days.size) days.add('');
    for (const date of days)
      await emit({
        record_key: date ? id + '_' + date : id,
        parcel: { parcel_identifier: id },
        captures: [
          { from: parcel, name: 'parcels' },
          { from: sales, name: 'transfers' },
        ],
      });
  }
}
