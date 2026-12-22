// City of Las Cruces property value comparison. Field suffixes are not chronological.
// Verify the year labels in the actual response before publishing any valuation.
const url =
  'https://services1.arcgis.com/ejcbAsQEUUGWEyzb/arcgis/rest/services/All_Properties_Value_Difference__2017_to_2024__Updated_WFL1/FeatureServer/2/query';
const years = [
  [2017, '_12_13_14_15'],
  [2018, '_12_13_14_15_16'],
  [2019, '_12_13_14_15_16_17'],
  [2020, '_12_13_14'],
  [2021, '_12_13'],
  [2022, '_12'],
  [2023, '_1'],
  [2024, ''],
];
const fields = [
  'PARCELNUMB',
  'SITUSADDRS',
  'SUBNAME',
  'BLOCK',
  'LOT',
  'TOWNSHIP',
  'RNGE',
  'SECTION',
  'TOTALACRES',
  'TOTALSQFT',
  ...years.flatMap(([, s]) => ['BLDGVALUE' + s, 'LANDVALUE' + s]),
];
const isParcel = (id) =>
  typeof id === 'string' && /^(?!0{13}$)\d{13}$/.test(id);
function request(id) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["PARCELNUMB='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  const id = input?.request_identifier ?? input?.parcel_id;
  if (
    Object.keys(params ?? {}).length ||
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !isParcel(id)
  )
    throw Error('EXPECTED_ONE_PARCEL');
  const response = await tools.http.request(request(id));
  if (response.status !== 200) throw Error('PARCEL_HTTP_FAILURE');
  const data = response.json(),
    a = data?.features?.[0]?.attributes;
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1 ||
    a?.PARCELNUMB !== id ||
    Object.keys(a).length !== fields.length ||
    !fields.every((k) => Object.hasOwn(a, k))
  )
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save('values', response);
}
