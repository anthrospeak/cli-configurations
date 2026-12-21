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
};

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
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (
    !stateId(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features)
  )
    return false;
  const [, key, fields] = layers[name];
  if (data.features.length !== 1) return false;
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.[key] === id &&
      Object.keys(a).sort().join() === fields.split(',').sort().join() &&
      localPin(a.PARCELID)
    );
  });
}
export async function fetch({ input, params, tools }) {
  const keys =
    input && typeof input === 'object' && !Array.isArray(input)
      ? Object.keys(input)
      : [];
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !stateId(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]],
    name = 'parcels';
  const reply = await tools.http.request(request(name, id));
  if (reply.status !== 200 || !exact(name, reply.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save(name, reply);
}
