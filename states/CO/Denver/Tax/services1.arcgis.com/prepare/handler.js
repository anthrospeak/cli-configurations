const layer =
  'https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/ArcGIS/rest/services/ODC_PROP_PARCELS_A/FeatureServer/245';

export async function fetch({ input, params, tools }) {
  const id = input?.parcel_id;
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {}).length !== 1 ||
    typeof id !== 'string' ||
    !/^\d{13}$/.test(id) ||
    /^0+$/.test(id)
  )
    throw Error('Expected only parcel_id as a 13-digit Denver schedule');
  const response = await tools.http.request({
    url: layer + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["SCHEDNUM='" + id + "'"],
      outFields: ['*'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  });
  if (response.status !== 200) throw Error('Denver parcel HTTP ' + response.status);
  const data = response.json();
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.features[0].attributes?.SCHEDNUM !== id
  )
    throw Error('Missing or conflicting Denver schedule');
  const p = data.features[0].attributes;
  if (!p.SITUS_ADDRESS_LINE1 || !/^[1-9]\d*$/.test(p.SITUS_ADDR_NBR) || !p.SITUS_STR_NAME?.trim())
    throw Error('Missing Denver situs');
  await tools.capture.save('parcel', response);

  const metadata = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: { f: ['json'] },
  });
  if (
    metadata.status !== 200 ||
    metadata.json().id !== 245 ||
    !metadata.json().editingInfo?.dataLastEditDate
  )
    throw Error('Missing parcel publication');
  await tools.capture.save('publication', metadata);
}
