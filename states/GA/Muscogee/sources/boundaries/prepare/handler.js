const isPin = (id) =>
  typeof id === 'string' && /^(?!000 000 000$)\d{3} \d{3} \d{3}$/.test(id);

function selector(input, params) {
  const keys = Object.keys(input ?? {});
  const id = input?.request_identifier ?? input?.parcel_id;
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    Object.keys(params ?? {}).length ||
    !isPin(id)
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  return id;
}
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

export async function fetch({ input, params, tools }) {
  const id = selector(input, params);
  const response = await tools.http.request(request('boundaries', id));
  if (response.status !== 200) throw Error('GIS HTTP ' + response.status);
  const data = response.json();
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1 ||
    data.features[0]?.attributes?.TaxPIN !== id ||
    !data.features[0]?.geometry ||
    data.spatialReference?.wkid !== 4326
  )
    throw Error('INVALID_GIS_RECORD');
  await tools.capture.save('boundaries', response);
}
