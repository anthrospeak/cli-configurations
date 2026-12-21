const localPin = (id) =>
  typeof id === 'string' && /^\d{3}-\d{4}-\d{4,6}$/.test(id);
const layers = {
  transfers: [
    'Parcel_Trans_History_gdb/FeatureServer/1',
    'tax_bill_id',
    'tax_bill_id,pxfer_date,status',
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
      returnGeometry: ['false'],
      orderByFields: ['pxfer_date ASC'],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (
    !localPin(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features)
  )
    return false;
  const [, key, fields] = layers[name];

  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.[key] === id &&
      Object.keys(a).sort().join() === fields.split(',').sort().join()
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
    !localPin(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]],
    name = 'transfers';
  const reply = await tools.http.request(request(name, id));
  if (reply.status !== 200 || !exact(name, reply.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save(name, reply);
}
