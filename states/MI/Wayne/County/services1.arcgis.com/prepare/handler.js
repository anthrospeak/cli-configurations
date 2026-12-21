const endpoint =
  'https://services1.arcgis.com/b6rkZNtCd6Mx2gvB/arcgis/rest/services/Parcels_AssessmentData/FeatureServer/0/query';
const key = 'pnum';
export async function fetch({ input, params, tools }) {
  const id = input?.parcel_id;
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {}).join() !== 'parcel_id' ||
    typeof id !== 'string' ||
    !/^(?=.*[1-9])[0-9][A-Za-z0-9.-]{4,34}$/.test(id)
  )
    throw Error('Expected only a parcel_id string');
  const response = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      where: [key + "='" + id + "'"],
      outFields: ['*'],
      outSR: ['4326'],
      returnGeometry: ['true'],
      f: ['json'],
    },
  });
  if (response.status !== 200) throw Error('Parcel service HTTP ' + response.status);
  const d = response.json();
  if (
    d.error ||
    d.exceededTransferLimit ||
    !Array.isArray(d.features) ||
    d.features.length !== 1 ||
    d.features.some(
      (f) =>
        f.attributes?.[key] !== id || (f.attributes.pnum2 != null && f.attributes.pnum2 !== id),
    )
  )
    throw Error('Missing, truncated or conflicting parcel response');
  await tools.capture.save('record', response);
}
