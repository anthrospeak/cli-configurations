const service =
  'https://services5.arcgis.com/v2WhhBBaFU3T6oWm/arcgis/rest/services/';
const pinOK = (s) =>
  typeof s === 'string' && /^11-\d{2}-\d{4}-\d{4}-\d{2}-\d$/.test(s);
function query(path, where, fields, options = {}) {
  return {
    url: service + path + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
      ...options,
    },
  };
}
function one(data, fields) {
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return null;
  const a = data.features[0]?.attributes;
  return a && Object.keys(a).sort().join() === fields.split(',').sort().join()
    ? a
    : null;
}
const parcelFields =
  'PIN,Propaddrnu,propaddrdi,propstre_1,propStre_2,Full_Address,propcity,propstate,propzip,propclass,Acres';
function parcelRequest(pin) {
  return query(
    'Berrien_County_Parcels_2024/FeatureServer/1',
    "PIN='" + pin + "'",
    parcelFields,
    { returnGeometry: ['true'], returnCentroid: ['true'], outSR: ['4326'] },
  );
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  const id = input?.[keys[0]];
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !pinOK(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const response = await tools.http.request(parcelRequest(id));
  if (response.status !== 200 || one(response.json(), parcelFields)?.PIN !== id)
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save('parcels', response);
}
