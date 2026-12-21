const layer =
  'https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/ArcGIS/rest/services/ODC_PROP_PARCELS_A/FeatureServer/245';

async function acquireParcel({ input, params, tools }) {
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

  // The parcel publication contains one sale summary. Check for a shared
  // reception in this same layer before using the reported consideration.
  if (p.SALE_DATE != null && p.SALE_PRICE > 0) {
    if (typeof p.RECEPTION_NUM !== 'string' || !/^0*[1-9]\d*$/.test(p.RECEPTION_NUM))
      throw Error('Missing sale reception');
    const total = await tools.http.request({
      url: layer + '/query',
      method: 'GET',
      multiValueQueryString: {
        where: ["RECEPTION_NUM='" + p.RECEPTION_NUM + "'"],
        returnCountOnly: ['true'],
        f: ['json'],
      },
    });
    if (total.status !== 200 || !Number.isSafeInteger(total.json().count) || total.json().count < 1)
      throw Error('Incomplete sale count');
    await tools.capture.save('receptions', total);
  }
  // Publication metadata supports the residential assessment only.
  if (!/^SFR\b/i.test(p.D_CLASS_CN) || !(p.APPRAISED_TOTAL_VALUE > 0)) return;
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
