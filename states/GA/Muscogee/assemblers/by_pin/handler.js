const isPin = (id) =>
  typeof id === 'string' && /^(?!000 000 000$)\d{3} \d{3} \d{3}$/.test(id);
const root =
  'https://ccggisprod.columbusga.org/server/rest/services/Energov/Energov/MapServer/';
const layers = {
  sites: [
    0,
    'TaxPIN,Address,AddressNumber,StreetPrefix,StreetName,StreetType,StreetSuffix,ZipCode,Subaddress,ZipCodeCity,City,BuildingNumber,Floor',
  ],
  boundaries: [1, 'TaxPIN,GISAcreage'],
};
function request(name, id) {
  const [layer, fields] = layers[name];
  return {
    url: root + layer + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["TaxPIN='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}

function sameRequest(actual, expected) {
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

// The two public map layers have independent cardinality. Join only a
// one-to-one pair with the same literal TaxPIN in both evidence bodies.
export async function assemble({ sources, tools, emit }) {
  function index(name) {
    const result = new Map();
    for (const input of sources[name]) {
      const [c] = input.captures;
      if (input.captures.length !== 1 || c.name !== name)
        throw Error('UNEXPECTED_LAYER');
      const data = JSON.parse(tools.readText(c));
      const id = data?.features?.[0]?.attributes?.TaxPIN;
      if (
        !isPin(id) ||
        data.error ||
        data.exceededTransferLimit ||
        !Array.isArray(data.features) ||
        data.features.length !== 1 ||
        !sameRequest(c.request, request(name, id)) ||
        result.has(id) ||
        (input.request_identifier != null && input.request_identifier !== id) ||
        (input.parcel != null && input.parcel.parcel_identifier !== id)
      )
        throw Error('INVALID_LAYER_EVIDENCE');
      result.set(id, c);
    }
    return result;
  }
  const sites = index('sites'),
    boundaries = index('boundaries');
  if (
    sites.size !== boundaries.size ||
    [...sites.keys()].some((id) => !boundaries.has(id))
  )
    throw Error('UNMATCHED_PARCEL');
  for (const [id, site] of sites)
    await emit({
      record_key: id,
      parcel: { parcel_identifier: id },
      captures: [
        { from: site, name: 'sites' },
        { from: boundaries.get(id), name: 'boundaries' },
      ],
    });
}
