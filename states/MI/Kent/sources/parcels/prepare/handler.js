// City of Grand Rapids Public Planning Map. Only property-site fields for address.
const fields =
  'PNUM,PPN_TEXT,PROPERTYADDRESS,PROPADDRESSNUMBER,PROPADDSTREET,PROPADDRESSCITY,PROPADDRESSSTATE_ZIPCODE,GOVERNMENTALUNIT,TAXPARCEL_FLAG,CONDO_FLAG,COMMONELEMENT_FLAG,PROPERTYCLASS,LEGAL_DESC,ACREAGE,SEVTRIBUNAL1,TAXABLETRIBUNAL1,SEVTRIBUNAL2,TAXABLETRIBUNAL2'.split(
    ',',
  );
function isParcel(id) {
  return typeof id === 'string' && /^41-\d{2}-\d{2}-\d{3}-\d{3}$/.test(id);
}
function request(id) {
  return {
    url: 'https://maps.grcity.us/arcgis/rest/services/ArcGIS_Online/Public_Planning_Map/MapServer/2/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["PNUM='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id) {
  const row = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    row?.PNUM === id &&
    row.PPN_TEXT === id.replace(/-/g, '') &&
    Object.keys(row).length === fields.length &&
    fields.every((k) => Object.hasOwn(row, k))
  );
}
export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {});
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    !isParcel(input[keys[0]]) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  const id = input[keys[0]];
  const reply = await tools.http.request(request(id));
  if (reply.status !== 200 || !exact(reply.json(), id))
    throw Error('INVALID_KENT_PARCEL');
  await tools.capture.save('parcels', reply);
}
