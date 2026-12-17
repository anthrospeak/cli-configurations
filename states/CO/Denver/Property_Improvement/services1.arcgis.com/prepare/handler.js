const base = 'https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/ArcGIS/rest/services/';
function schedule(input) {
  const values = [
    input.parcel_id,
    input.parcel?.parcel_identifier,
    input.request_identifier,
    input.source_identifier,
    input.property?.parcel_identifier,
  ].filter((x) => x != null);
  const id = values[0];
  if (
    typeof id !== 'string' ||
    !/^\d{13}$/.test(id) ||
    values.some((x) => x !== id) ||
    (input.county && input.county !== 'Denver')
  )
    throw Error('Expected a single Denver schedule as 13 digits of text');
  const query =
    typeof input.multiValueQueryString === 'string'
      ? JSON.parse(input.multiValueQueryString)
      : input.multiValueQueryString;
  if (query?.where && (query.where.length !== 1 || query.where[0] !== "SCHEDNUM='" + id + "'"))
    throw Error('Seed schedule mismatch');
  return id;
}

async function query(tools, key, path, where, fields = '*', extra = {}) {
  const response = await tools.http.request({
    url: base + path + '/query',
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
      ...extra,
    },
  });
  if (response.status !== 200) throw Error(key + ' HTTP ' + response.status);
  const data = response.json();
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete Denver ' + key);
  await tools.capture.save(key, response);
  return data.features.map((x) => x.attributes);
}

export async function fetch({ input, tools }) {
  const id = schedule(input);
  const where = "SCHEDNUM='" + id + "'";
  const parcels = await query(tools, 'parcel', 'ODC_PROP_PARCELS_A/FeatureServer/245', where, '*', {
    returnGeometry: ['true'],
    outSR: ['4326'],
  });
  const p = parcels[0];
  if (
    parcels.length !== 1 ||
    p.SCHEDNUM !== id ||
    !p.SITUS_ADDR_NBR ||
    !p.SITUS_STR_NAME ||
    p.SITUS_CITY !== 'DENVER' ||
    p.SITUS_STATE !== 'CO'
  )
    throw Error('Expected one Denver situs');
  const seed = input.address;
  function check(x, y) {
    if (x != null && String(x).trim().toUpperCase() !== String(y ?? '').toUpperCase())
      throw Error('Seed address mismatch');
  }
  check(seed?.street_number, p.SITUS_ADDR_NBR);
  check(seed?.street_name, p.SITUS_STR_NAME);
  check(seed?.street_suffix_type, p.SITUS_STR_NAME_POST_TYPE);
  check(seed?.street_pre_directional_text, p.SITUS_STR_NAME_PRE_DIR);
  check(seed?.street_post_directional_text, p.SITUS_STR_NAME_POST_DIR);
  check(seed?.unit_identifier, p.SITUS_UNIT_IDENT);
  check(seed?.postal_code, p.SITUS_ZIP?.slice(0, 5));
  check(seed?.city_name, p.SITUS_CITY);
  check(seed?.state_code, 'CO');
  check(seed?.county_name, 'Denver');
  const tables = [
    ['residential', 'RESIDENTIALCONST', 316],
    ['commercial', 'COMMERCIALCONST', 317],
    ['demolition', 'DEMOLITION', 318],
  ];
  let count = 0;
  for (const [key, code, layer] of tables) {
    const rows = await query(
      tools,
      key,
      'ODC_DEV_' + code + 'PERMIT_P/FeatureServer/' + layer,
      where,
    );
    if (rows.some((r) => r.SCHEDNUM !== id)) throw Error('Permit parcel mismatch');
    count += rows.length;
  }
  if (!count) throw Error('No Denver construction or demolition permits');
}
