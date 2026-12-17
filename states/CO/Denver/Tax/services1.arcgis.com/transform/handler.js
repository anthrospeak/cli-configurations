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
  const cardPath = 'ODC_real_property_residential_characteristics/FeatureServer/50';
  const cards = (await table('residential', cardPath, "PARID='" + id + "'")).features.map(
    (f) => f.attributes,
  );
  for (const r of cards) {
    if (
      r.PARID !== id ||
      String(r.SITE_NBR) !== address.street_number ||
      r.SITE_NAME !== address.street_name ||
      r.SITE_MODE !== p.SITUS_STR_NAME_POST_TYPE ||
      (r.SITE_DIR && r.SITE_DIR !== address.street_pre_directional_text) ||
      r.SITE_MORE ||
      address.unit_identifier ||
      r.LEGL_DESCRIPTION?.trim() !== p.LEGAL_DESC?.trim()
    )
      throw Error('Conflicting residential card');
  }
  const card = cards[0];
  // This is an assessment roll. Require its publication vintage AND the
  // Colorado 2026 residential reduction and both assessment bases. Do not
  // roll the year forward automatically or infer an annual bill.
  if (request('publication').url !== service + cardPath) throw Error('Unknown publication');
  const publication = JSON.parse(await readCapture('publication'));
  const year = new Date(publication.editingInfo.dataLastEditDate).getUTCFullYear();
  if (
    publication.id !== 50 ||
    !Number.isFinite(card?.TOT_ASMT_RED) ||
    !Number.isFinite(card?.APPR_TOT_LOC)
  )
    throw Error('Missing assessment evidence');
  if (
    year !== 2026 ||
    cards.length !== 1 ||
    card.PROP_CLASS !== 'SINGLE FAMILY RESIDENCE' ||
    !(card.TOTAL_VALUE > 0) ||
    Math.abs(card.TOT_ASMT_RED - Math.min(card.TOTAL_VALUE * 0.1, 70000)) > 1 ||
    card.APPR_TOT_LOC !== card.TOTAL_VALUE - card.TOT_ASMT_RED ||
    card.APPR_TOT_SCH !== card.TOTAL_VALUE ||
    Math.abs(card.ASSESS_VALUE - card.APPR_TOT_LOC * 0.068) > 10 ||
    Math.abs(card.ASSESS_VALUE_SCH - card.APPR_TOT_SCH * 0.0705) > 10
  )
    throw Error('Cannot establish assessment year and bases');
  for (const [a, b] of Object.entries({
    TAX_DIST: 'TAX_DIST',
    TOTAL_VALUE: 'APPRAISED_TOTAL_VALUE',
    ASMT_APPR_LAND: 'APPRAISED_LAND_VALUE',
    ASMT_APPR_IMPR: 'APPRAISED_IMP_VALUE',
    ASSESS_VALUE: 'ASSESSED_TOTAL_VALUE_LOCAL',
    ASSESS_VALUE_SCH: 'ASSESSED_TOTAL_VALUE_SCH',
    ASMT_TAXABLE: 'TAXABLE_AMT_LOCAL',
    ASMT_TAXABLE_SCH: 'TAXABLE_AMT_SCH',
    ASMT_EXEMPT_AMT: 'EXEMPT_AMT_LOCAL',
    ASMT_EXEMPT_AMT_SCH: 'EXEMPT_AMT_SCH',
  })) {
    if ((!Number.isFinite(card[a]) && a !== 'TAX_DIST') || card[a] !== p[b])
      throw Error('Assessment mismatch ' + a);
  }
  const tax = {
    tax_year: year,
    property_market_value_amount: card.TOTAL_VALUE,
    property_land_amount: card.ASMT_APPR_LAND,
    property_building_amount: card.ASMT_APPR_IMPR,
    property_assessed_value_amount: card.ASSESS_VALUE,
    property_taxable_value_amount: card.ASMT_TAXABLE,
    property_exemption_amount: card.ASMT_EXEMPT_AMT,
    county_taxable_value_amount: card.ASMT_TAXABLE,
    city_taxable_value_amount: card.ASMT_TAXABLE,
    school_taxable_value_amount: card.ASMT_TAXABLE_SCH,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  await emit('tax', 'tax', tax, 'parcel', 'residential', 'publication');
  await link('property_has_tax', 'property', 'tax');
  await emit(
    'file',
    'file',
    {
      name: 'Denver residential assessment ' + year + ' for ' + id,
      original_url:
        request('residential').url + '?where=PARID%3D%27' + id + '%27&outFields=%2A&f=json',
    },
    'residential',
  );
  await link('property_has_file', 'property', 'file');
  await link('tax_has_file', 'tax', 'file');
}
