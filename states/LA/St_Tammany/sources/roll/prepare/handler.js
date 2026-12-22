// STPAO certified 2026 assessments. Return only an explicit standalone homestead
// designation. Null does not establish that a parcel has no exemptions.
const url =
  'https://services5.arcgis.com/Ph2T7y7nG3DrfrQ1/arcgis/rest/services/2026_STPAO_Certified_Tax_Roll_view/FeatureServer/0/query';
const fields = [
  'assessment_num',
  'physical_address1',
  'property_description',
  'lot_no',
  'block_no',
  'tax_year',
];
const validId = (id) =>
  typeof id === 'string' && /^(?!0+$)[0-9]{1,6}$/.test(id);
const query = (id) => ({
  where: ["assessment_num='" + id + "'"],
  outFields: [
    fields.join(',') +
      ",CASE WHEN exempt_type = 'HOMESTEAD' THEN 'HOMESTEAD' ELSE NULL END AS homestead",
  ],
  returnGeometry: ['false'],
  resultRecordCount: ['2'],
  f: ['json'],
});
function assessment(data, id) {
  const names = [...fields, 'homestead'];
  if (
    data?.error ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1 ||
    (data.exceededTransferLimit !== undefined &&
      data.exceededTransferLimit !== false) ||
    !Array.isArray(data.fields) ||
    data.fields.length !== names.length
  )
    return null;
  const a = data.features[0]?.attributes;
  if (
    a?.assessment_num !== id ||
    a.tax_year !== 2026 ||
    ![null, 'HOMESTEAD'].includes(a.homestead) ||
    Object.keys(a).length !== names.length ||
    !names.every(
      (k) =>
        Object.hasOwn(a, k) &&
        data.fields.some((f) => f?.name === k) &&
        (k === 'tax_year' || a[k] === null || typeof a[k] === 'string'),
    )
  )
    return null;
  return a;
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    Object.keys(params ?? {}).length ||
    !validId(input[keys[0]])
  )
    throw Error('INVALID_ASSESSMENT_SELECTOR');
  const id = input[keys[0]];
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  });
  if (response.status !== 200) throw Error('ROLL_HTTP_' + response.status);
  if (!assessment(response.json(), id)) throw Error('INVALID_ASSESSMENT');
  await tools.capture.save('roll', response);
}
