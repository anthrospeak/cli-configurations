// City of Flint only. PIDdash is the literal municipal key, without a county prefix.
const url =
  'https://services5.arcgis.com/lqqWNtSxx8Akj04A/arcgis/rest/services/Main_COF_Parcel_view/FeatureServer/0/query';
const fields =
  'PIDdash,PIDText,Prop_Add,Prop_Num,Prop_Dir,Prop_Stree,Prop_Unit,Prop_City,Prop_State,Prop_Zip,Use_Type,Year_Built,LegalDesc,Zoning,LandNetAcr,HomeSEV,Land_Value,Resb_Value'.split(
    ',',
  );
const validId = (id) =>
  typeof id === 'string' &&
  /^\d{2}-\d{2}-\d{3}-\d{3}$/.test(id) &&
  /[1-9]/.test(id);
function request(id) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["PIDdash='" + id + "'"],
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
    a?.PIDdash === id &&
    a.PIDText === id.replaceAll('-', '') &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {}),
    id = input?.request_identifier ?? input?.parcel_id;
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !validId(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_FLINT_PARCEL_ID');
  const r = await tools.http.request(request(id));
  if (r.status !== 200 || !exact(r.json(), id))
    throw Error('INVALID_FLINT_PARCEL_RESPONSE');
  await tools.capture.save('parcel', r);
}
