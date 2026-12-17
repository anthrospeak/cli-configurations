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
  const permits = [];
  const seen = new Set();
  for (const [source, code, layerId] of [
    ['residential', 'RESIDENTIALCONST', 316],
    ['commercial', 'COMMERCIALCONST', 317],
    ['demolition', 'DEMOLITION', 318],
  ]) {
    const path = 'ODC_DEV_' + code + 'PERMIT_P/FeatureServer/' + layerId;
    const permitsTable = await table(source, path, "SCHEDNUM='" + id + "'");
    for (const { attributes: r } of permitsTable.features) {
      if (
        r.SCHEDNUM !== id ||
        r.ADDRESS?.trim() !== p.SITUS_ADDRESS_LINE1 ||
        String(r.ADDRESS_NUMBER) !== address.street_number ||
        r.ADDRESS_STREETNAME !== address.street_name ||
        (r.ADDRESS_STREETDIR || null) !== address.street_pre_directional_text ||
        (r.ADDRESS_STREETTYPE || null) !== p.SITUS_STR_NAME_POST_TYPE ||
        (r.ADDRESS_UNIT || null) !== address.unit_identifier ||
        (r.ADDRESS_UNITTYPE || null) !== p.SITUS_UNIT_TYPE
      )
        throw Error('Permit does not match parcel and situs');
      if (!r.PERMIT_NUM || seen.has(r.PERMIT_NUM))
        throw Error('Missing or duplicate Denver permit number');
      seen.add(r.PERMIT_NUM);
      permits.push({ r, source });
    }
  }
  if (!permits.length) throw Error('No Denver permits');
  permits.sort(
    (a, b) => b.r.DATE_ISSUED - a.r.DATE_ISSUED || a.r.PERMIT_NUM.localeCompare(b.r.PERMIT_NUM),
  );
  await emit(
    'parcel',
    'parcel',
    { parcel_identifier: id },
    'parcel',
    'residential',
    'commercial',
    'demolition',
  );
  const date = (timestamp) =>
    timestamp == null ? null : new Date(timestamp).toISOString().slice(0, 10);
  for (const [i, { r, source }] of permits.entries()) {
    const key = 'property_improvement_' + (i + 1);
    const work = r.CLASS?.toUpperCase();
    const type = {
      residential: 'ResidentialConstruction',
      commercial: 'CommercialConstruction',
      demolition: 'Demolition',
    }[source];
    const action =
      source === 'demolition'
        ? 'Remove'
        : { 'NEW BUILDING': 'New', ADDITION: 'Addition', 'ALTERATION/TENANT FINISH': 'Alteration' }[
            work
          ] || null;
    const owner = /^HOME OWNER$/i.test(r.CONTRACTOR_NAME);
    // FINAL_DATE is the permit final, not necessarily a construction or inspection date.
    const improvement = {
      permit_number: r.PERMIT_NUM,
      improvement_type: action === 'Addition' ? 'BuildingAddition' : type,
      improvement_action: action,
      application_received_date: date(r.DATE_RECEIVED),
      permit_issue_date: date(r.DATE_ISSUED),
      permit_close_date: date(r.FINAL_DATE),
      improvement_status: r.CANCEL
        ? 'Cancelled'
        : r.FINAL_DATE
          ? 'Completed'
          : r.DATE_ISSUED
            ? 'Permitted'
            : null,
      completion_date: null,
      contractor_type: owner ? 'DIY' : null,
    };
    if (owner) improvement.is_owner_builder = true;
    if (Number.isFinite(r.PERMIT_FEE)) improvement.fee = r.PERMIT_FEE;
    await emit('property_improvement', key, improvement, source);
    await link('property_has_property_improvement', 'property', key);
    // Only one direct parcel and address link is allowed. All other permits
    // are linked through this same property, with their own source records.
    if (i === 0) {
      await link('parcel_has_property_improvement', 'parcel', key);
      await link('property_improvement_has_address', key, 'normalized_address');
    }
    if (/\b(?:INC|LLC|CORP|CORPORATION|COMPANY|LTD)\b/i.test(r.CONTRACTOR_NAME)) {
      const contractor = 'company_' + (i + 1);
      await emit(
        'company',
        contractor,
        { name: r.CONTRACTOR_NAME.trim(), sunbiz_document_number: null },
        source,
      );
      await link('property_improvement_has_contractor', key, contractor);
    }
  }
}
