// GIS WebTech, Lumpkin County Parcels (2025). Use the padded map and lot
// string exactly as printed. Omit the owner, mailing fields and ZCTA overlay.
const url =
  'https://services6.arcgis.com/BAJNi3EgCdtQ1BCG/arcgis/rest/services/Lumpkin_2025Parcels/FeatureServer/0/query';
const valid = (id) =>
  typeof id === 'string' &&
  /^(?![0 ]+$)[A-Z0-9]{3,6} {1,4}[0-9]{3}[A-Z0-9]{0,6}$/.test(id) &&
  id.indexOf(' ') + id.match(/ +/)[0].length === 7;
function query(id) {
  return {
    where: ["PARCEL_NO='" + id + "'"],
    outFields: [
      'PARCEL_NO,PARCEL_N_1,parcel_n_2,HOUSE_NO,STREET_NAM,UNIT,LEGAL_DESC,TOTALACRES,GIS_ACRES',
    ],
    returnGeometry: ['true'],
    outSR: ['4326'],
    resultRecordCount: ['2'],
    f: ['json'],
  };
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  const id = input?.parcel_id ?? input?.request_identifier;
  if (
    !valid(id) ||
    !keys.length ||
    keys.some(
      (k) =>
        !['parcel_id', 'request_identifier'].includes(k) || input[k] !== id,
    ) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected one Lumpkin parcel identifier as a string');
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  });
  if (response.status !== 200)
    throw Error('Lumpkin GIS HTTP ' + response.status);
  // Keep the response intact for evidence checks and explicit CLI outcomes.
  const result = response.json();
  if (!result || (!result.error && !Array.isArray(result.features)))
    throw Error('Invalid GIS response');
  await tools.capture.save('parcel', response);
}
