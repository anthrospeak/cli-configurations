// NC OneMap polygon layer. New Hanover uses a hyphenated PIN with a dotted suffix.
// Select only parcel, situs, valuation and last-sale evidence.
const fields =
  'parno,nparno,stcntyfips,cntyname,sstate,siteadd,sunit,scity,szip,saddno,saddpref,saddstr,saddsttyp,saddstsuf,legdecfull,subdivisio,struct,structno,structyear,parusedesc,parusedsc2,gisacres,parvaltype,parval,landval,improvval,saledate,saledatetx,sourceref'.split(
    ',',
  );
const pin = (id) =>
  typeof id === 'string' &&
  /^(?!0000-00-0000\.000$)\d{4}-\d{2}-\d{4}\.\d{3}$/.test(id);
function query(id) {
  return {
    method: 'GET',
    url: 'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query',
    multiValueQueryString: {
      where: ["nparno='37129_" + id + "'"],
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
    a.nparno === '37129_' + id &&
    a.stcntyfips === '37129' &&
    a.cntyname === 'New Hanover' &&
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
  if (!exact(response.json(), id))
    throw Error('EXPECTED_ONE_NEW_HANOVER_PARCEL');
  await tools.capture.save('parcel', response);
}
