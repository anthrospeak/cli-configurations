const service = 'https://services1.arcgis.com/zdB7qR0BtYrg0Xpl/ArcGIS/rest/services/';
function situs(p) {
  const zip = p.SITUS_ZIP?.match(/^(\d{5})(?:-(\d{4}))?$/);
  if (
    !/^[1-9]\d*$/.test(p.SITUS_ADDR_NBR) ||
    !p.SITUS_STR_NAME?.trim() ||
    !/[A-Z]/i.test(p.SITUS_STR_NAME) ||
    /^(?:UNKNOWN|UNASSIGNED|UNNAMED|NO ADDRESS|NONE|N\/?A|NULL|TBD|NOT ASSIGNED|VACANT|UNAVAILABLE)$/i.test(
      p.SITUS_STR_NAME.trim(),
    ) ||
    (p.SITUS_UNIT_IDENT != null &&
      (!p.SITUS_UNIT_IDENT.trim() ||
        /^(?:UNKNOWN|NONE|N\/?A|TBD|NULL)$/i.test(p.SITUS_UNIT_IDENT.trim()))) ||
    zip?.[1] === '00000' ||
    !zip ||
    p.SITUS_STATE !== 'CO' ||
    p.SITUS_CITY !== 'DENVER' ||
    p.SITUS_ADDRESS_LINE2 ||
    (p.SITUS_UNIT_TYPE && !p.SITUS_UNIT_IDENT)
  )
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  function request(key) {
    const matches = captures.filter((c) => c.name === key);
    if (matches.length !== 1) throw Error('Missing or duplicate capture ' + key);
    return matches[0].request;
  }
  const parcelPath = 'ODC_PROP_PARCELS_A/FeatureServer/245';
  const parcelRequest = request('parcel');
  const query = parcelRequest.multiValueQueryString;
  if (
    parcelRequest.method !== 'GET' ||
    parcelRequest.url !== service + parcelPath + '/query' ||
    query?.where?.length !== 1 ||
    query.outFields?.[0] !== '*'
  )
    throw Error('Unexpected parcel query');
  const layer = JSON.parse(await readCapture('parcel'));
  if (layer.error || layer.exceededTransferLimit || !Array.isArray(layer.features))
    throw invalidSourceRecord;
  const feature = layer.features[0];
  const p = feature?.attributes;
  const id = p?.SCHEDNUM;
  if (
    layer.features.length !== 1 ||
    typeof id !== 'string' ||
    !/^\d{13}$/.test(id) ||
    /^0+$/.test(id) ||
    query.where[0] !== "SCHEDNUM='" + id + "'" ||
    (input.captures.request_identifier != null && input.captures.request_identifier !== id)
  )
    throw invalidSourceRecord;
  if ([p.MAPNUM, p.BLKNUM, p.PARCELNUM, p.APPENDAGE].join('') !== id)
    throw invalidSourceRecord;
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

  // Require both independently rounded assessment bases and the 2026
  // publication vintage. A layer edit date alone does not identify a roll.
  const req = request('publication');
  const meta = JSON.parse(await readCapture('publication'));
  const year = new Date(meta.editingInfo?.dataLastEditDate).getUTCFullYear();
  const value = p.APPRAISED_TOTAL_VALUE;
  if (
    req.method !== 'GET' ||
    req.url !== service + parcelPath ||
    meta.id !== 245 ||
    meta.error ||
    year !== 2026 ||
    !/^SFR\b/i.test(p.D_CLASS_CN) ||
    !(value > 0) ||
    value !== p.APPRAISED_LAND_VALUE + p.APPRAISED_IMP_VALUE ||
    Math.abs(p.ASSESSED_TOTAL_VALUE_LOCAL - (value - Math.min(value * 0.1, 70000)) * 0.068) > 10 ||
    Math.abs(p.ASSESSED_TOTAL_VALUE_SCH - value * 0.0705) > 10
  )
    throw invalidSourceRecord;
  for (const basis of ['LOCAL', 'SCH']) {
    const assessed = p['ASSESSED_TOTAL_VALUE_' + basis];
    const amounts = [
      p['ASSESSED_LAND_VALUE_' + basis],
      p['ASSESSED_BLDG_VALUE_' + basis],
      p['EXEMPT_AMT_' + basis],
      p['TAXABLE_AMT_' + basis],
    ];
    if (
      ![...amounts, value, p.APPRAISED_LAND_VALUE, p.APPRAISED_IMP_VALUE].every(
        (x) => Number.isFinite(x) && x >= 0,
      ) ||
      assessed !== amounts[0] + amounts[1] ||
      assessed !== amounts[2] + amounts[3]
    )
      throw Error('Assessment mismatch ' + basis);
  }
  const tax = {
    tax_year: year,
    property_market_value_amount: value,
    property_land_amount: p.APPRAISED_LAND_VALUE,
    property_building_amount: p.APPRAISED_IMP_VALUE,
    property_assessed_value_amount: p.ASSESSED_TOTAL_VALUE_LOCAL,
    property_taxable_value_amount: p.TAXABLE_AMT_LOCAL,
    property_exemption_amount: p.EXEMPT_AMT_LOCAL,
    county_taxable_value_amount: p.TAXABLE_AMT_LOCAL,
    city_taxable_value_amount: p.TAXABLE_AMT_LOCAL,
    school_taxable_value_amount: p.TAXABLE_AMT_SCH,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  await emit('tax', 'tax', tax, 'parcel', 'publication');
  await link('property_has_tax', 'property', 'tax');

  await emit(
    'file',
    'file',
    {
      name: 'Denver property record ' + id,
      original_url:
        request('parcel').url +
        '?where=SCHEDNUM%3D%27' +
        id +
        '%27&outFields=%2A&returnGeometry=true&outSR=4326&f=json',
    },
    'parcel',
  );
  await link('property_has_file', 'property', 'file');
  await link('tax_has_file', 'tax', 'file');
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["receptions"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
