const url =
  'https://gis.hennepin.us/arcgis/rest/services/HennepinData/LAND_PROPERTY/MapServer/1/query';
function where(id) {
  if (typeof id !== 'string' || !/^(?!0{13})\d{13}$/.test(id))
    throw Error('Expected 13-digit Hennepin parcel ID');
  return "PID='" + id + "'";
}
function parcel(data, clause) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    throw Error('Expected one complete WGS84 county parcel');
  const feature = data.features[0];
  if (where(feature.attributes.PID) !== clause || feature.attributes.PROPERTY_STATUS_CD !== '0')
    throw Error('Missing or non-current parcel');
  return feature;
}
async function acquireParcel({ input, tools, params }) {
  if (!input || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Only parcel_id is accepted');
  const clause = where(input.parcel_id);
  const r = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: [clause],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  });
  if (r.status !== 200) throw Error('Hennepin parcel HTTP ' + r.status);
  parcel(r.json(), clause);
  await tools.capture.save('parcel', r);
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
