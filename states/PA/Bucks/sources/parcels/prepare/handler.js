// Bucks County GIS. Noncommercial use only. No resale.
// https://dataportal-bucksgis.opendata.arcgis.com/
const layers = {
  parcels: [
    'Parcels',
    'PARCEL_NUM',
    'PARCEL_NUM,ADDRESS,MUNICIPALITY,DEED_AREA,LAND_USE_CODE,LAND_VALUE,BUILDING_VALUE,TOTAL_VALUE',
  ],
};
function valid(id) {
  return (
    typeof id === 'string' &&
    /^(?!00-000-000$)\d{2}-\d{3}[A-Z]?-[0-9]{3}[A-Z0-9.-]{0,18}$/.test(id) &&
    !/[-.]$|[-.]{2}/.test(id)
  );
}
function request(name, id) {
  const [layer, key, fields] = layers[name];
  return {
    url:
      'https://services3.arcgis.com/SP47Tddf7RK32lBU/arcgis/rest/services/Bucks_County_' +
      layer +
      '/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(name, data, id) {
  const [, key, fields] = layers[name];
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.[key] === id &&
    Object.keys(a).sort().join() === fields.split(',').sort().join()
  );
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier ?? input?.parcel_id;
  if (
    !valid(id) ||
    Object.keys(input).length !== 1 ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const response = await tools.http.request(request('parcels', id));
  if (response.status !== 200) throw Error('GIS_HTTP_ERROR');
  if (!exact('parcels', response.json(), id))
    throw Error('INVALID_GIS_RESPONSE');
  await tools.capture.save('parcels', response);
}
