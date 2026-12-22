// City of Rocky Mount, Edgecombe County parcel snapshot. The owner address
// columns and unallocated sale price are deliberately outside the projection.
const fields =
  'parcel,pin,pinsuf,linkpin,location,propdescr,subdivisio,zone,acreage,landval,bldgval,netval,deferred,deeddate,bk_pg,deeddatest'.split(
    ',',
  );
const valid = (id) =>
  typeof id === 'string' && /^(?!0000-00-0000)\d{4}-\d{2}-\d{4}$/.test(id);
function query(id) {
  return {
    method: 'GET',
    url: 'https://services.arcgis.com/4MdqIsNzxG7xyTvf/arcgis/rest/services/Public_Notification_Edgecombe_Parcels/FeatureServer/12/query',
    multiValueQueryString: {
      where: ["parcel='" + id + "'"],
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
    a?.parcel === id &&
    a.pin === id.replace(/-/g, '') &&
    a.pinsuf === '00' &&
    a.linkpin === a.pin + a.pinsuf &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
export async function fetch({ input, params, tools }) {
  const keys = input && typeof input === 'object' ? Object.keys(input) : [];
  if (
    keys.length !== 1 ||
    !['parcel_id', 'request_identifier'].includes(keys[0]) ||
    !valid(input[keys[0]]) ||
    Object.keys(params || {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]];
  const response = await tools.http.request(query(id));
  if (response.status !== 200) throw Error('GIS_HTTP_ERROR');
  if (!exact(response.json(), id)) throw Error('EXPECTED_ONE_EDGECOMBE_PARCEL');
  await tools.capture.save('parcel', response);
}
