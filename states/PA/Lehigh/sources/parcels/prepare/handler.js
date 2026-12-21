// City of Allentown. WARDACCTNO is the city parcel number, distinct from PIN + PARNUM.
// Select the 2026 baseline only. No projected increases, parties or billing fields.
const capture = 'parcels';
const url =
  'https://services1.arcgis.com/WUqVDRuvIiIiH2Pl/arcgis/rest/services/Tax_Parcels_With_Proposed_Increase_2027/FeatureServer/0/query';
const fields =
  'WARDACCTNO,WARDACCTNO_1,PIN,CNTYPIN,PARNUM,PARNUM_1,LONUM,HINUM,PROPERTYADDR,CLASS,BLOCK,LOT,ZONING,SUBDIV,UNITS,XLIVUTS,TOTASMT,TaxableLand,TaxableImpr,TotalTaxable,F2026LandTax,F2026ImprovTax,F2026TotalTax';
const query = (id) => ({
  where: ["WARDACCTNO='" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
});

const validAccount = (id) => typeof id === 'string' && /^(?!0+$)[0-9]{9}$/.test(id);
function exact(obj, fields) {
  return obj && Object.keys(obj).sort().join() === fields.split(',').sort().join();
}
function single(data, fields) {
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    exact(data.features[0]?.attributes, fields)
  );
}

function validResponse(data, id) {
  if (!single(data, fields)) return false;
  const a = data.features[0].attributes;
  return (
    data.geometryType === 'esriGeometryPolygon' &&
    data.spatialReference?.wkid === 4326 &&
    a.WARDACCTNO === id &&
    a.WARDACCTNO_1 === id &&
    typeof a.PIN === 'string' &&
    /^(?!0+$)\d{12}$/.test(a.PIN) &&
    a.PIN === a.CNTYPIN &&
    typeof a.PARNUM === 'string' &&
    /^(?!0+$)\d{1,3}$/.test(a.PARNUM) &&
    Number(a.PARNUM) === a.PARNUM_1
  );
}
export async function fetch({ input, params, tools }) {
  const keys =
    input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : [];
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !validAccount(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]];
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  });
  if (response.status !== 200 || !validResponse(response.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE');
  await tools.capture.save(capture, response);
}
