// Indiana GIS Data Harvest Program, Parcel Boundaries of Indiana 2025.
const url =
  'https://gisdata.in.gov/server/rest/services/Hosted/Parcel_Boundaries_of_Indiana_2025/FeatureServer/0/query';
const fields = [
  'parcel_id',
  'state_parcel_id',
  'county_fips',
  'source_originator',
  'dlgf_prop_address',
  'dlgf_prop_address_city',
  'dlgf_prop_address_state',
  'dlgf_prop_address_zip',
  'dlgf_prop_class_code',
  'latitude',
  'longitude',
];
const valid = (id) =>
  typeof id === 'string' && /^79-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(id);
const query = (id) => ({
  where: ["county_fips='18157' AND parcel_id='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    Object.keys(params ?? {}).length ||
    !valid(input[keys[0]])
  )
    throw Error('INVALID_TIPPECANOE_PARCEL_SELECTOR');
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: query(input[keys[0]]),
  });
  if (response.status !== 200) throw Error('PARCEL_HTTP_' + response.status);
  await tools.capture.save('parcel', response);
}
