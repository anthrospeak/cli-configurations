// Glynn County GIS, 2026 tax digest. The main layer explicitly excludes
// condominiums. The county publishes those as a separate point layer.
// Field groups follow the digest workbook (ArcGIS eb6c3544ea3c4fbfa3c2d8b49574a57b).
const root = 'https://services.arcgis.com/5iWzb1srkjPDXmpL/arcgis/rest/services/';
const layers = {
  parcel: root + 'CAMA_Data_2026/FeatureServer/0/query',
  condo: root + 'CAMA_Condominium_Data_2026/FeatureServer/0/query',
};
const query = (id) => ({
  where: ["PARCEL_ID='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});
// Check consideration against both partitions of this digest. No other parcel
// rows are requested. Consumers check counts before assigning a price.
function countQuery(a) {
  const [m, d, y] = a.SALES.split('/');
  const dates = new Set();
  for (const month of [+m, m.padStart(2, '0')])
    for (const day of [+d, d.padStart(2, '0')]) dates.add("'" + month + '/' + day + '/' + y + "'");
  return {
    where: ['SALES IN (' + [...dates].join(',') + ") AND SALES1='" + a.SALES1 + "'"],
    returnCountOnly: ['true'],
    f: ['json'],
  };
}

// CSV and legacy direct selectors may use either printed form of this APN.
function selector(input, params) {
  const keys = Object.keys(input ?? {});
  if (
    !keys.length ||
    Array.isArray(input) ||
    Object.keys(params ?? {}).length ||
    keys.some(
      (k) =>
        !['request_identifier', 'parcel_id'].includes(k) ||
        typeof input[k] !== 'string' ||
        !/^0[1-9]-?\d{5}$/.test(input[k]),
    )
  )
    throw Error('Expected a Glynn request_identifier or parcel_id string');
  const ids = keys.map((k) => input[k].replace('-', ''));
  if (ids[0] !== ids.at(-1)) throw Error('Conflicting Glynn identifiers');
  return ids[0];
}

export async function fetch({ input, params, tools }) {
  const apn = selector(input, params);
  const id = apn.slice(0, 2) + '-' + apn.slice(2);
  async function get(name, url, multiValueQueryString) {
    const response = await tools.http.request({ method: 'GET', url, multiValueQueryString });
    if (response.status !== 200) throw Error('Digest HTTP ' + response.status);
    await tools.capture.save(name, response);
    return response.json();
  }

  // Only an explicit empty parcel partition warrants reading the condo partition.
  // Retain invalid or ambiguous results for the individual offline consumers.
  const main = await get('parcel', layers.parcel, query(id));
  const empty =
    !main?.error &&
    !main?.exceededTransferLimit &&
    Array.isArray(main?.features) &&
    main.features.length === 0;
  const data = empty ? await get('condo', layers.condo, query(id)) : main;
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return;
  const a = data.features[0]?.attributes;
  if (
    a?.PARCEL_ID !== id ||
    a.PARDAT !== apn ||
    typeof a.SALES !== 'string' ||
    !/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(a.SALES) ||
    typeof a.SALES1 !== 'string' ||
    !/^\d{1,13}$/.test(a.SALES1) ||
    +a.SALES1 === 0
  )
    return;
  for (const key of Object.keys(layers)) await get(key + 'count', layers[key], countQuery(a));
}
