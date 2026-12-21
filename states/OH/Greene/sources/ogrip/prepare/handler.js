// Ohio Statewide Parcels Public View.
const fields =
  'County LocalParcelID StateParcelID StateLUC SitusAddressAll CurrentTo CAMADataSite Shape__Area'.split(
    ' ',
  );
const valid = (id) => typeof id === 'string' && /^[A-Z][0-9]{17}$/.test(id);
function request(id) {
  return {
    url: 'https://services2.arcgis.com/MlJ0G8iWUyC7jAmu/arcgis/rest/services/OhioStatewidePacels_full_view/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: [`County='Greene' AND LocalParcelID='${id}'`],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.LocalParcelID === id &&
    a.County === 'Greene' &&
    a.StateParcelID === '39057-' + id &&
    (!a.CAMADataSite ||
      a.CAMADataSite ===
        'https://gis.greenecountyohio.gov/GIMS/?Parid=' +
          id +
          '&slayer=0&exprnum=0') &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  const id = input?.[keys[0]];
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !valid(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const response = await tools.http.request(request(id));
  if (response.status !== 200)
    throw Error('PARCEL_SERVICE_HTTP_' + response.status);
  if (!exact(response.json(), id)) throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save('parcel', response);
}
