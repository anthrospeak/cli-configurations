// MnGeo opt-in parcels. Exclude owner and taxpayer details and unallocated sale amounts.
const url =
  'https://enterprise.gisdata.mn.gov/aghost/rest/services/us_mn_state_mngeo/plan_parcels_open/FeatureServer/0/query';
const fields = [
  'county_pin,state_pin,co_code,co_name,state_code,n_standard,polyptrel,exp_date',
  'anumberpre,anumber,anumbersuf,st_pre_mod,st_pre_dir,st_pre_typ,st_pre_sep,st_name,st_pos_typ,st_pos_dir,st_pos_mod',
  'sub_type1,sub_id1,sub_type2,sub_id2,postcomm,ctu_name,zip,zip4',
  'abb_legal,lot,block,plat_name,section,township,range,range_dir,acres_deed,acres_poly',
  'year_built,num_units,home_style,fin_sq_ft,useclass1,useclass2,useclass3,useclass4,multi_uses',
  'tax_year,mkt_year,total_tax,emv_total,emv_land,emv_bldg,homestead,wshd_dst,sale_date',
]
  .join(',')
  .split(',');
const validPin = (id) =>
  typeof id === 'string' && /^(?!0{9})[0-9]{9}$/.test(id);
function query(id) {
  return {
    where: ["co_code='27019' AND county_pin='" + id + "'"],
    outFields: [fields.join(',')],
    returnGeometry: ['true'],
    outSR: ['4326'],
    resultRecordCount: ['2'],
    f: ['json'],
  };
}
function exact(data, id) {
  const r = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    r?.county_pin === id &&
    r.state_pin === '27019-' + id &&
    r.co_code === '27019' &&
    r.co_name === 'Carver' &&
    r.state_code === 'MN' &&
    fields.every((k) => Object.hasOwn(r, k)) &&
    Object.keys(r).length === fields.length
  );
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  const id = input?.request_identifier ?? input?.parcel_id;
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    Object.keys(params ?? {}).length ||
    !validPin(id)
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  });
  if (response.status !== 200 || !exact(response.json(), id))
    throw Error('INVALID_CARVER_PARCEL');
  await tools.capture.save('parcel', response);
}
