// The six-character map segment includes significant spaces.
const valid = (id) =>
  typeof id === 'string' &&
  /^[1-9]-[A-Z0-9][A-Z0-9 -]{5}-[A-Z0-9][A-Z0-9-]{0,7}$/.test(id);
const layers = {
  roll: [
    '17',
    'PID',
    'PID,TaxYear,TaxRoll_IsActive,RealValue,MarketValue,BuildingAndObxfValue,RealExclusionValue,PersonalValue,CountyAmountBilled,CityAmountBilled',
  ],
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
export async function fetch({ input, params, tools }) {
  const keys =
    input && typeof input === 'object' && !Array.isArray(input)
      ? Object.keys(input)
      : [];
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !valid(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]],
    name = 'roll';
  const reply = await tools.http.request(request(name, id));
  if (reply.status !== 200 || !exact(name, reply.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save(name, reply);
}
