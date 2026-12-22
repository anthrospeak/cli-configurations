// Livingston Parish Government parcel table. Select situs and parcel evidence only.
const url =
  'https://services6.arcgis.com/mSEzdNclc2tW7uJE/arcgis/rest/services/Livingston_Parish_Parcels/FeatureServer/0/query';
const fields = [
  'ParcelNumb',
  'ParcelNu_1',
  'Address_Nu',
  'Street_Nam',
  'Legal_Desc',
  'Subdivisio',
  'Lot',
  'Block',
  'Section',
  'Township',
  'Range',
  'Assessed_V',
  'HomesteadV',
  'SaleDate',
  'DeedNumber',
  'Book',
  'Page',
];
const validId = (id) =>
  typeof id === 'string' &&
  id.length <= 50 &&
  /^[A-Za-z0-9][A-Za-z0-9 .-]*$/.test(id) &&
  /\d/.test(id) &&
  id.trim() === id;
const query = (id) => ({
  where: ["ParcelNumb='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['false'],
  resultRecordCount: ['2'],
  f: ['json'],
});

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  if (
    Array.isArray(input) ||
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    Object.keys(params ?? {}).length ||
    !validId(input[keys[0]])
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: query(input[keys[0]]),
  });
  if (response.status !== 200) throw Error('GIS_HTTP_' + response.status);
  await tools.capture.save('parcel', response);
}
