// Hopkinsville Accela Basemap, Parcels824. Current PARCEL_ID includes internal
// spaces. PARCELID is an older identifier. Only physical address fields qualify.
const url = 'https://services9.arcgis.com/IQlUcmqslgffs5GD/arcgis/rest/services/Accela_Basemap_WFL1/FeatureServer/384/query';
const fields = ['PARCEL_ID', 'Year', 'Location', 'PHY_CITY', 'PHY_ST', 'PHY_ZIP', 'ASST_VAL'];
const valid = (id) => typeof id === 'string' && /^(?![0 .-]+$)\d{3}-\d{2} \d{2} \d{3}\.\d{2}$/.test(id);
const query = (id) => ({
  f: ['json'],
  where: ["PARCEL_ID='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['false'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
});

function exact(data, id) {
  const feature = data?.features?.[0], a = feature?.attributes;
  return valid(id) && !data?.error && !data?.exceededTransferLimit &&
    data?.geometryType === 'esriGeometryPolygon' && data.spatialReference?.wkid === 4326 &&
    Array.isArray(data.fields) && data.fields.length === fields.length &&
    data.fields.every((field, i) => field?.name === fields[i]) &&
    Array.isArray(data.features) && data.features.length === 1 &&
    a?.PARCEL_ID === id && Object.keys(a).length === fields.length &&
    fields.every((key) => Object.hasOwn(a, key)) &&
    Object.keys(feature).every((key) => ['attributes', 'centroid'].includes(key));
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  const id = input?.parcel_id ?? input?.request_identifier;
  if (keys.length !== 1 || !['parcel_id', 'request_identifier'].includes(keys[0]) ||
      !valid(id) || Object.keys(params ?? {}).length)
    throw Error('Expected one exact Hopkinsville parcel identifier as a string');
  const response = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(id) });
  if (response.status !== 200) throw Error('Parcel service HTTP ' + response.status);
  if (!exact(response.json(), id)) throw Error('Missing, ambiguous or conflicting assessment');
  await tools.capture.save('assessment', response);
}
