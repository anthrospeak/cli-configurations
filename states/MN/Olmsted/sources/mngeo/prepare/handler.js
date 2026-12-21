// MnGeo Open Parcels, Olmsted County. Request only identifiers, site,
// survey components, land use and estimated values.
const fields =
  'county_pin,state_pin,co_code,co_name,state_code,anumber,anumberpre,anumbersuf,st_name,st_pre_typ,st_pre_mod,st_pre_sep,st_pre_dir,st_pos_dir,st_pos_typ,st_pos_mod,sub_id1,sub_type1,sub_id2,sub_type2,postcomm,zip,zip4,lot,block,plat_name,section,township,range,range_dir,acres_deed,useclass1,useclass2,emv_land,emv_bldg,emv_total'.split(
    ',',
  );
const pin = (id) => typeof id === 'string' && /^(?!0{12})[0-9]{12}$/.test(id);
function request(id) {
  return {
    url: 'https://enterprise.gisdata.mn.gov/aghost/rest/services/us_mn_state_mngeo/plan_parcels_open/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: [`co_code='27109' AND county_pin='${id}'`],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(d, id) {
  const a = d?.features?.[0]?.attributes;
  return (
    !d?.error &&
    !d?.exceededTransferLimit &&
    Array.isArray(d?.features) &&
    d.features.length === 1 &&
    a?.county_pin === id &&
    a.co_code === '27109' &&
    a.co_name === 'Olmsted' &&
    a.state_code === 'MN' &&
    a.state_pin === '27109-' + id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {}),
    id = input?.[keys[0]];
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !pin(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const result = await tools.http.request(request(id));
  if (result.status !== 200 || !exact(result.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save('parcel', result);
}
