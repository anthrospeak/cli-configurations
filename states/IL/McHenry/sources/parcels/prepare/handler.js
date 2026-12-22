const isPin = (id) =>
  typeof id === 'string' && /^(?!00)\d{2}-\d{2}-\d{3}-\d{3}$/.test(id);

function selector(input, params) {
  const keys = Object.keys(input ?? {});
  const id = input?.request_identifier ?? input?.parcel_id;
  if (
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    Object.keys(params ?? {}).length ||
    !isPin(id)
  )
    throw Error('INVALID_PARCEL_SELECTOR');
  return id;
}

const fields = [
  'ParcelNumber',
  'County',
  'LegalDescription',
  'ParcelArea',
  'Latitude',
  'Longitude',
  'SiteAddress',
  'SiteState',
  'SiteCity',
  'SiteZip',
  'SiteAddressHouseNumber',
  'SiteAddressPrefixDirectional',
  'SiteAddressStreetName',
  'SiteAddressStreetSuffix',
  'SiteAddressPostDirectional',
  'SiteAddressUnitNumber',
  'SiteAddressCity',
  'SiteAddressZip',
  'SiteAddressZip4',
];
function request(id) {
  return {
    url: 'https://services1.arcgis.com/6iYC5AXXYapRVNzl/arcgis/rest/services/McHenry_County_TaxParcels/FeatureServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["ParcelNumber='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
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
    data.spatialReference?.wkid === 4326 &&
    a?.ParcelNumber === id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}

export async function fetch({ input, params, tools }) {
  const id = selector(input, params);
  const res = await tools.http.request(request(id));
  if (res.status !== 200 || !exact(res.json(), id))
    throw Error('INVALID_PARCEL');
  await tools.capture.save('parcels', res);
}
