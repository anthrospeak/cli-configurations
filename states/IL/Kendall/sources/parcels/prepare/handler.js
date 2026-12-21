const valid = (id) =>
  typeof id === 'string' && /^(?!00)\d{2}-\d{2}-\d{3}-\d{3}$/.test(id);
const layers = {
  parcels: [
    'Current_Cadastral_Features/FeatureServer/1',
    'pin',
    'pin,pin_dashless,site_address,site_csz,legal,zoning,gross_acres,gis_acres,total_assessed,non_farm_land,farm_land,non_farm_building,farm_building,tax_billed',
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
    name = 'parcels';
  const reply = await tools.http.request(request(name, id));
  if (reply.status !== 200 || !exact(name, reply.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save(name, reply);
}
