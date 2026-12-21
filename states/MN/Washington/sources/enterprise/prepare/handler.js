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
    returnGeometry: ['true'],
    outSR: ['4326'],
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
function saleDate(r) {
  if (r.sale_date == null || r.sale_date === 0 || r.sale_date === -9999) return null;
  if (
    !Number.isSafeInteger(r.sale_date) ||
    r.sale_date % 86400000 !== 0 ||
    !Number.isSafeInteger(r.exp_date) ||
    r.sale_date > r.exp_date
  )
    throw Error('Invalid date of last sale');
  const date = new Date(r.sale_date).toISOString().slice(0, 10);
  if (date < '1901-01-01' || date === '1970-01-01') throw Error('Placeholder sale date');
  return date;
}
function checkPrice(r) {
  const date = saleDate(r);
  if (!date || r.sale_value == null || [0, -9999].includes(r.sale_value)) return null;
  if (!Number.isSafeInteger(r.sale_value) || r.sale_value < 0) throw Error('Invalid sale value');
  // A repeated amount on this date can represent shared consideration.
  return {
    where: [`co_code='27163' AND sale_date=DATE '${date}' AND sale_value=${r.sale_value}`],
    returnCountOnly: ['true'],
    f: ['json'],
  };
}
function unique(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid sale count');
  return data.count === 1;
}
async function acquireParcel({ input, params, tools }) {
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
  const priceQuery = checkPrice(r);
  if (priceQuery) {
    const count = await get(priceQuery);
    unique(count.json());
    await tools.capture.save('consideration', count);
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
