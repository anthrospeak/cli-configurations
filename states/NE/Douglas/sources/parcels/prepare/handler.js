// Douglas County GIS, public assessor parcel layer. Project only site and physical facts.
const fields =
  'PIN,PROPERTY_A,HOUSE,STREET_DIR,STREET_NAM,STREET_TYP,APARTMENT,PROP_CITY,PROP_ZIP,SEC_TWN_RN,ADDITION_N,LOT,BLOCK,LEGAL1,LEGAL2,LEGAL3,LEGAL4,NUMBLDGS,BLDG_YRBLT,BLDG_DESC,BLDG_STORY,ACRES,SQ_FEET'.split(
    ',',
  );
const validPin = (id) =>
  typeof id === 'string' && /^(?!0{10})[0-9]{10}$/.test(id);
function request(id) {
  return {
    url: 'https://dcgis.org/server/rest/services/vector/Parcels_public/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["PIN='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    data.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    a?.PIN === id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
export async function fetch({ input, params, tools }) {
  const id = input?.parcel_id ?? input?.request_identifier;
  if (
    !validPin(id) ||
    Object.keys(input).length !== 1 ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PIN');
  const response = await tools.http.request(request(id));
  if (response.status !== 200 || !exact(response.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save('parcels', response);
}
