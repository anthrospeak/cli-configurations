// NC OneMap. Preserve the Vance parcel number verbatim, including internal spaces.
// Request only identification, situs, cadastral, and assessment evidence.
const fields =
  'parno,nparno,stcntyfips,cntyname,sstate,siteadd,sunit,scity,szip,saddno,saddpref,saddstname,saddstr,saddsttyp,saddstsuf,struct,structyear,parusedesc,parusecd2,gisacres,parvaltype,parval,landval,improvval'.split(
    ',',
  );
const pin = (id) =>
  typeof id === 'string' &&
  /^(?![0 ]+$)(?:\d{4}[ A-Z]\d{5}[A-Z]?|(?:GOV|RR)-\d{3})$/.test(id);
function query(id) {
  return {
    method: 'GET',
    url: 'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query',
    multiValueQueryString: {
      where: ["nparno='37181_" + id + "'"],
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
    a?.parno === id &&
    a.nparno === '37181_' + id &&
    a.stcntyfips === '37181' &&
    a.cntyname === 'Vance' &&
    a.sstate === 'NC' &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
export async function fetch({ input, params, tools }) {
  const keys = input && typeof input === 'object' ? Object.keys(input) : [];
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !pin(input[keys[0]]) ||
    Object.keys(params || {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]];
  const response = await tools.http.request(query(id));
  if (response.status !== 200) throw Error('ONEMAP_HTTP_ERROR');
  if (!exact(response.json(), id)) throw Error('EXPECTED_ONE_VANCE_PARCEL');
  await tools.capture.save('parcel', response);
}
