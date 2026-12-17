const service = 'https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/ArcGIS/rest/services/';
function situs(p) {
  const zip = p.SITUS_ZIP?.match(/^(\d{5})(?:-(\d{4}))?$/);
  if (
    !p.SITUS_ADDR_NBR ||
    !p.SITUS_STR_NAME ||
    !zip ||
    p.SITUS_STATE !== 'CO' ||
    p.SITUS_CITY !== 'DENVER' ||
    p.SITUS_ADDRESS_LINE2 ||
    (p.SITUS_UNIT_TYPE && !p.SITUS_UNIT_IDENT)
  )
    throw Error('Incomplete Denver situs');
  const street = [
    p.SITUS_ADDR_NBR,
    p.SITUS_ADDR_NBR_SUFFIX,
    p.SITUS_STR_NAME_PRE_MOD,
    p.SITUS_STR_NAME_PRE_DIR,
    p.SITUS_STR_NAME_PRE_TYPE,
    p.SITUS_STR_NAME,
    p.SITUS_STR_NAME_POST_TYPE,
    p.SITUS_STR_NAME_POST_DIR,
    p.SITUS_STR_NAME_POST_MOD,
    p.SITUS_UNIT_TYPE,
    p.SITUS_UNIT_IDENT,
  ]
    .filter(Boolean)
    .join(' ');
  if (street !== p.SITUS_ADDRESS_LINE1?.trim().replace(/\s+/g, ' '))
    throw Error('Inconsistent parcel address components');
  const suffix = p.SITUS_STR_NAME_POST_TYPE;
  return {
    country_code: 'US',
    state_code: 'CO',
    county_name: 'Denver',
    city_name: p.SITUS_CITY,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    street_number: [p.SITUS_ADDR_NBR, p.SITUS_ADDR_NBR_SUFFIX].filter(Boolean).join(' '),
    street_name: [
      p.SITUS_STR_NAME_PRE_MOD,
      p.SITUS_STR_NAME_PRE_TYPE,
      p.SITUS_STR_NAME,
      p.SITUS_STR_NAME_POST_MOD,
    ]
      .filter(Boolean)
      .join(' '),
    street_pre_directional_text: p.SITUS_STR_NAME_PRE_DIR || null,
    street_post_directional_text: p.SITUS_STR_NAME_POST_DIR || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: p.SITUS_UNIT_IDENT || null,
    route_number: null,
  };
}

// Denver indexes plats with the subdivision either before or after the lot and block.
function plat(text) {
  const value = text?.trim().toUpperCase().replace(/\s+/g, ' ') || '';
  const first = value.match(/^L\s*(\d+(?: & \d+)*) BLK\s*(\d+) (.+)$/);
  const last = value.match(/^(.+) (?:B|BLK)\s*(\d+) L\s*(\d+(?: & \d+)*)$/);
  if (!first && !last) return null;
  return first
    ? { lot: first[1], block: first[2], subdivision: first[3] }
    : { lot: last[3], block: last[2], subdivision: last[1] };
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  function request(key) {
    const matches = captures.filter((c) => c.name === key);
    if (matches.length !== 1) throw Error('Missing or duplicate capture ' + key);
    return matches[0].request;
  }
  async function table(key, path, where) {
    const req = request(key);
    if (
      req.method !== 'GET' ||
      req.url !== service + path + '/query' ||
      (where && req.multiValueQueryString?.where?.[0] !== where)
    )
      throw Error('Unexpected query for ' + key);
    const result = JSON.parse(await readCapture(key));
    if (result.error || result.exceededTransferLimit || !Array.isArray(result.features))
      throw Error('Incomplete ' + key);
    return result;
  }
  const parcelPath = 'ODC_PROP_PARCELS_A/FeatureServer/245';
  const layer = await table('parcel', parcelPath);
  const feature = layer.features[0];
  const p = feature?.attributes;
  const id = p?.SCHEDNUM;
  if (
    layer.features.length !== 1 ||
    typeof id !== 'string' ||
    !/^\d{13}$/.test(id) ||
    request('parcel').multiValueQueryString.where[0] !== "SCHEDNUM='" + id + "'" ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier, input.parcel_id].some(
      (x) => x != null && x !== id,
    )
  )
    throw Error('Schedule mismatch');
  const address = situs(p);
  const legal = plat(p.LEGAL_DESC);
  async function link(type, from, to) {
    await writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to + '_' + type });
  }
  for (const { name, request } of captures)
    await writeJson('source_http_request_' + name.replace(/-/g, '_'), request);
  async function emit(type, name, entity, ...keys) {
    await writeJson(name, entity);
    for (const key of keys)
      await link(
        type + '_has_source_http_request',
        name,
        'source_http_request_' + key.replace(/-/g, '_'),
      );
  }
  await emit('normalized_address', 'normalized_address', address, 'parcel');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: p.LEGAL_DESC?.trim() || null,
  };
  if (legal) property.subdivision = legal.subdivision;
  if (p.ZONE_10) property.zoning = p.ZONE_10;
  if (p.TOT_UNITS > 0) property.number_of_units = p.TOT_UNITS;
  if (/^SFR\b/i.test(p.D_CLASS_CN)) {
    property.property_usage_type = 'Residential';
    property.structure_form = 'SingleFamilyDetached';
  }
  if (p.RES_ORIG_YEAR_BUILT >= 1000) {
    property.property_structure_built_year = p.RES_ORIG_YEAR_BUILT;
    property.build_status = 'Improved';
  }
  await emit('property', 'property', property, 'parcel');
  const location = {
    township: null,
    range: null,
    section: null,
    lot: legal?.lot || null,
    block: legal?.block || null,
  };
  const rings = feature.geometry?.rings;
  // Derive a map location from the WGS84 parcel extent. The situs X/Y are State Plane feet.
  if (rings?.length && layer.spatialReference?.wkid === 4326) {
    const points = rings.flat();
    const midpoint = (axis) => {
      const values = points.map((point) => point[axis]);
      return (Math.min(...values) + Math.max(...values)) / 2;
    };
    location.longitude = midpoint(0);
    location.latitude = midpoint(1);
  }
  await emit('location', 'location', location, 'parcel');
  await link('property_has_address', 'property', 'normalized_address');
  await link('property_has_location', 'property', 'location');
  const salesPath = 'ODC_real_property_sales_and_transfers/FeatureServer/51';
  const transfers = (await table('transfers', salesPath, 'PARID=' + id)).features.map(
    (x) => x.attributes,
  );
  const counts = new Map();
  for (const { name } of captures.filter((c) => c.name.startsWith('counts-'))) {
    const data = await table(name, salesPath);
    for (const { attributes: r } of data.features) {
      if (counts.has(r.RECEPTION_NUM) || !Number.isInteger(r.parcel_count) || r.parcel_count < 1)
        throw Error('Invalid reception totals');
      counts.set(r.RECEPTION_NUM, { count: r.parcel_count, key: name });
    }
  }
  function date(r) {
    const digits = String(r.SALE_YEAR) + String(r.SALE_MONTHDAY).padStart(4, '0');
    if (!/^\d{8}$/.test(digits)) throw Error('Missing transfer date');
    const iso = digits.slice(0, 4) + '-' + digits.slice(4, 6) + '-' + digits.slice(6);
    if (new Date(iso + 'T00:00:00Z').toISOString().slice(0, 10) !== iso)
      throw Error('Invalid transfer date');
    return iso;
  }
  transfers.sort((a, b) => date(b).localeCompare(date(a)) || b.RECEPTION_NUM - a.RECEPTION_NUM);
  // The parcel summary may only report a subset of instruments. If the
  // same reception appears on both sources its dates and price must agree.
  const summary = transfers.find((r) => String(r.RECEPTION_NUM) === p.RECEPTION_NUM);
  if (
    summary &&
    ((p.SALE_DATE != null && date(summary) !== new Date(p.SALE_DATE).toISOString().slice(0, 10)) ||
      (p.SALE_PRICE != null && summary.SALE_PRICE !== p.SALE_PRICE))
  )
    throw Error('Assessor transfer mismatch');
  const seen = new Set();
  for (const [i, r] of transfers.entries()) {
    if (
      !Number.isSafeInteger(r.PARID) ||
      String(r.PARID).padStart(13, '0') !== id ||
      !Number.isSafeInteger(r.RECEPTION_NUM) ||
      !counts.has(r.RECEPTION_NUM) ||
      seen.has(r.RECEPTION_NUM)
    )
      throw Error('Unmatched or duplicate transfer');
    seen.add(r.RECEPTION_NUM);
    const { count, key } = counts.get(r.RECEPTION_NUM);
    const sale = { ownership_transfer_date: date(r) };
    // Zero-dollar transfers do not establish a purchase price. A bulk deed does not allocate a price to this parcel.
    if (count === 1 && r.SALE_PRICE > 0) sale.purchase_price_amount = r.SALE_PRICE;
    const name = 'sales_history_' + (i + 1);
    await emit('sales_history', name, sale, 'transfers', key);
    // The Sales History schema permits one property and one file relationship.
    if (i === 0) {
      await link('property_has_sales_history', 'property', name);
      await emit(
        'file',
        'file',
        {
          name: 'Denver transfers for schedule ' + id,
          original_url: request('transfers').url + '?where=PARID%3D' + id + '&outFields=%2A&f=json',
        },
        'transfers',
      );
      await link('property_has_file', 'property', 'file');
      await link('sales_history_has_file', name, 'file');
    }
  }
  if (!transfers.length) throw Error('No indexed transfers since 2010');
}
