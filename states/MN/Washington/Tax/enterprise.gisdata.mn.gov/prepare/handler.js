// Washington County via MnGeo's opt-in open parcels, Minnesota GAC parcel standard.
const url =
  'https://enterprise.gisdata.mn.gov/aghost/rest/services/us_mn_state_mngeo/plan_parcels_open/FeatureServer/0/query';
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const upper = (v) => clean(v).toUpperCase();
const placeholder =
  /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|TBD|UNNAMED|UNAVAILABLE|VARIOUS|MULTIPLE|UNADDRESSED|VACANT|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO VALUE|N A|NA|UNK|PENDING|TBA|BOX|LOT|TRACT)\b/;
function query(id) {
  if (typeof id !== 'string' || !/^(?!0{13})\d{13}$/.test(id))
    throw Error('Expected a 13-digit Washington PIN');
  return {
    where: [`co_code='27163' AND county_pin='${id}'`],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  };
}
function parcel(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete parcel');
  const feature = data.features[0],
    r = feature.attributes;
  if (
    r.co_code !== '27163' ||
    r.co_name !== 'Washington' ||
    r.state_code !== 'MN' ||
    r.state_pin !== '27163-' + r.county_pin ||
    typeof r.county_pin !== 'string' ||
    r.n_standard !== 0 ||
    r.polyptrel !== 0 ||
    !Number.isSafeInteger(r.exp_date) ||
    r.exp_date <= 0
  )
    throw Error('Conflicting or nonstandard parcel');
  if (
    ![
      'anumber',
      'st_name',
      'anumberpre',
      'anumbersuf',
      'st_pre_dir',
      'st_pos_dir',
      'st_pos_typ',
      'st_pre_typ',
      'st_pre_mod',
      'st_pre_sep',
      'st_pos_mod',
      'zip4',
      'sub_type1',
      'sub_id1',
      'sub_type2',
      'sub_id2',
      'postcomm',
      'ctu_name',
      'zip',
    ].every((k) => Object.hasOwn(r, k)) ||
    !Number.isSafeInteger(r.anumber) ||
    r.anumber <= 0 ||
    !upper(r.st_name) ||
    placeholder.test(upper(r.st_name))
  )
    throw Error('Missing property address');
  return feature;
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Expected parcel_id alone');
  async function get(multiValueQueryString) {
    const response = await tools.http.request({ url, method: 'GET', multiValueQueryString });
    if (response.status !== 200) throw Error('MnGeo HTTP ' + response.status);
    return response;
  }
  const result = await get(query(input.parcel_id));
  const { attributes: r } = parcel(result.json());
  if (r.county_pin !== input.parcel_id) throw Error('Unexpected PIN');

  await tools.capture.save('parcel', result);
}
