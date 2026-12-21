// Jefferson County KY Address Points, LOJIC / MetroSafe.
const url =
  'https://gis.lojic.org/maps/rest/services/LojicSolutions/OpenDataAddresses/MapServer/0/query';
const valid = (id) =>
  typeof id === 'string' && /^(?!0{12}$)\d{3}[A-Z0-9]{9}$/.test(id);
const query = (id) => ({
  f: ['json'],
  where: ["PARCELID='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
});
function select(data, id) {
  const a = data.features?.[0]?.attributes;
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !a ||
    a.PARCELID !== id ||
    a.STATE !== 'KY' ||
    a.COUNTY !== 'Jefferson' ||
    !Number.isSafeInteger(a.HOUSENO) ||
    a.HOUSENO <= 0 ||
    !Number.isSafeInteger(a.OBJECTID) ||
    !Number.isFinite(a.LATITUDE) ||
    !Number.isFinite(a.LONGITUDE) ||
    a.LATITUDE < 37.98 ||
    a.LATITUDE > 38.41 ||
    a.LONGITUDE < -85.98 ||
    a.LONGITUDE > -85.39 ||
    !/^(?:402\d\d|400(?:14|23|25|27|41|59)|401(?:18|77))$/.test(a.ZIPCODE)
  )
    throw Error('Expected one Jefferson KY address point for this parcel');
  const text = (k) => {
    if (typeof a[k] !== 'string') throw Error('Missing address column ' + k);
    return a[k].trim().replace(/\s+/g, ' ').toUpperCase();
  };
  const apt = text('APT'),
    pre = text('DIR'),
    name = text('STRNAME'),
    type = text('TYPE'),
    post = text('AVSUFDIR');
  const join = (...parts) => parts.filter(Boolean).join(' ');
  if (
    !name ||
    !type ||
    !text('SIFCODE') ||
    text('HAFHOUSE') ||
    text('AVPRETYPE') ||
    text('AVSTNAME') !== name ||
    text('AVSTTYPE') !== type ||
    text('AVDIR') !== pre ||
    text('ADDRESS') !== join(text('SIFCODE'), a.HOUSENO, apt) ||
    text('FULL_ADDRESS') !== join(a.HOUSENO, apt, pre, name, type, post)
  )
    throw Error('Unsupported or conflicting property address and apartment');
  return { a, apt, pre, name, type, post, municipality: text('MUNI_NAME') };
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (
    !valid(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a Jefferson parcel_id is supported');
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  });
  if (response.status !== 200)
    throw Error('Address points HTTP ' + response.status);
  select(response.json(), id);
  await tools.capture.save('point', response);
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
