const layers = { sales: 'Parcel_sales/MapServer/1' };
const fields =
  'parcel_number,document_number,date_of_sale,sale_type,house_number,house_number_suffix,prefix_directional,street_name,street_suffix,post_directional,address_city,state,zip_code,zip_plus_four,legal,subdivision,year_built';

const valid = (id) => typeof id === 'string' && /^(?!0{11}$)\d{11}$/.test(id);
function request(name, id) {
  return {
    method: 'GET',
    url:
      'https://arcgispublicmap.co.st-clair.il.us/server/rest/services/' + layers[name] + '/query',
    multiValueQueryString: {
      where: ["parcel_number='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['true'],
      outSR: ['4326'],
      orderByFields: ['date_of_sale ASC,document_number ASC'],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  if (!valid(id) || data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features))
    return false;
  return data.features.every((f) => {
    const a = f?.attributes;
    return (
      a?.parcel_number === id && Object.keys(a).sort().join() === fields.split(',').sort().join()
    );
  });
}

export async function fetch({ input, params, tools }) {
  const keys =
    input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : [];
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !valid(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]];
  for (const name of Object.keys(layers)) {
    const response = await tools.http.request(request(name, id));
    if (response.status !== 200 || !exact(name, response.json(), id))
      throw Error('INVALID_LAYER_RESPONSE');
    await tools.capture.save(name, response);
  }
}
