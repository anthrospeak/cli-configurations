// City of Goddard's Sedgwick County parcel snapshot. Site columns only.
const fields =
  'PIN,Prop_Addr,Prop_Unit,Prop_City,Prop_zip,Legal,ParcSqFTC,ParcAcresC,LandVal,ImprVal,TotVal,LandAsmtAM,ImprAsmtAM,TotAsmtAM,YRBuilt,FunctionDs,LivingUnit,SFLA'.split(
    ',',
  );
const validPin = (id) =>
  typeof id === 'string' && /^(?!0{8})[0-9]{8}$/.test(id);
function request(id) {
  return {
    url: 'https://services9.arcgis.com/TuMyQVg8YRPEnbjv/arcgis/rest/services/Sedgwick_County_Parcels_2021/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["PIN='" + id + "'"],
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
    data.spatialReference?.wkid === 4326 &&
    a?.PIN === id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier ?? input?.parcel_id;
  if (
    !validPin(id) ||
    Object.keys(input).length !== 1 ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PIN');
  const response = await tools.http.request(request(id));
  if (response.status !== 200 || !exact(response.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save('parcels', response);
}
