// Glynn County GIS, 2026 tax digest. The main layer explicitly excludes
// condominiums. The county publishes those as a separate point layer.
// Field groups follow the digest workbook (ArcGIS eb6c3544ea3c4fbfa3c2d8b49574a57b).
const root = 'https://services.arcgis.com/5iWzb1srkjPDXmpL/arcgis/rest/services/';
const layers = {
  parcel: root + 'CAMA_Data_2026/FeatureServer/0/query',
  condo: root + 'CAMA_Condominium_Data_2026/FeatureServer/0/query',
};
const valid = (id) => typeof id === 'string' && /^0[1-9]-\d{5}$/.test(id);
const clean = (x) => (x ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
const query = (id) => ({
  where: ["PARCEL_ID='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
});
function rows(data) {
  if (
    !Array.isArray(data?.features) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features.length > 1
  )
    throw Error('Ambiguous or incomplete digest result');
  return data.features;
}
const bad =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNADDRESSED|REDACTED|UNNAMED|UNAVAILABLE|TBD|TBA|T B D|TEST|MISSING|NO SITE|NO SITUS|NO NUMBER|NOT PROVIDED|NOT LISTED|NOT KNOWN|UNLOCATED|UNIDENTIFIED|TO BE DETERMINED|NOT ON FILE|NO STREET|NOT APPLICABLE|NOT SET|UNLISTED|UNDEFINED|UNDETERMINED|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|ADDRESS|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|AND|OR|APT|UNIT|STE|SUITE|BLDG|PARCEL|LOT|TRACT|PO BOX|P O BOX)\b/;
const suffixes =
  'Aly Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
function address(number, name, type, city, zip, unit, state = 'GA') {
  const suffix =
    suffixes.find((s) => s.toUpperCase() === type) ||
    { AV: 'Ave', ROAD: 'Rd', DRIVE: 'Dr', STREET: 'St', COURT: 'Ct', LANE: 'Ln' }[type];
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name.replaceAll('.', '')) ||
    /\b(?:ST|RD|LN|DR|CT|CIR|AVE) \d/.test(name) ||
    (type && !suffix) ||
    (city && (!/^[A-Z][A-Z .'-]+$/.test(city) || bad.test(city.replaceAll('.', '')))) ||
    (zip && !/^(?!00000)\d{5}(?:-\d{4})?$/.test(zip)) ||
    (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) || /^0+$|^\d+-\d+$/.test(unit) || bad.test(unit)))
  )
    throw Error('Invalid or missing site address');
  const dir = /^(N|S|E|W|NE|NW|SE|SW) /;
  const pre = name.match(dir)?.[1] || null;
  return {
    street_number: number,
    street_name: name.replace(dir, ''),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    state_code: state,
    country_code: 'US',
    route_number: /^(?:(?:US|GA) )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}
function point(longitude, latitude) {
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < 31.01 ||
    latitude > 31.454 ||
    longitude < -81.7836 ||
    longitude > -81.267
  )
    throw Error('Invalid Glynn coordinate');
  return { latitude, longitude };
}
function parcel(data, id, condo) {
  const feature = rows(data)[0],
    a = feature?.attributes;
  // Some condominium sub/lot values identify the unit's MULTI_OWNE code
  // while other rows use the building PIN. Both IDs are on this same feature.
  if (
    !valid(id) ||
    a?.PARCEL_ID !== id ||
    a.PARDAT !== id.replace('-', '') ||
    (!condo && (a.PARCELID !== a.PARDAT || a.DIST_CITY !== id.slice(0, 2))) ||
    !clean(a.PIN) ||
    !clean(a.LEGDAT) ||
    (a.PIN !== a.LEGDAT && !(condo && a.MULTI_OWNE === a.LEGDAT)) ||
    String(Number(id.slice(0, 2))) !== a.PARDAT4 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== (condo ? 'esriGeometryPoint' : 'esriGeometryPolygon')
  )
    throw Error('Missing or conflicting Glynn parcel identifiers');
  // Only LEGDAT is the CAMA situs. OWNDAT fields belong to owners.
  const number = clean(a.LEGDAT2),
    name = clean(a.LEGDAT3),
    type = clean(a.LEGDAT4);
  let city = clean(a.LEGDAT5),
    zip = clean(a.LEGDAT6),
    unit = '';
  if (condo) {
    unit = clean(a.UNIT_NUM);
    const road = [name, type].filter(Boolean).join(' ');
    const legalUnit = /\bUNIT +([A-Z0-9-]+)\b/.exec(clean(a.LEGDAT1))?.[1];
    const legalBuilding = /\bBLDG +(\d+)\b/.exec(clean(a.LEGDAT1))?.[1];
    if (
      (legalBuilding && legalBuilding !== number) ||
      !unit ||
      a.PARDAT3 !== 'CND:CND' ||
      clean(a.FULL_ROAD_NAME) !== road ||
      clean(a.FULL_ADDRESS) !== number + ' ' + road + ' #' + unit ||
      (legalUnit && legalUnit !== unit) ||
      (city && a.CITY && city !== clean(a.CITY)) ||
      (zip && a.ZIP_POSTAL && zip !== clean(a.ZIP_POSTAL))
    )
      throw Error('Unverified condominium address or unit');
    city ||= clean(a.CITY);
    zip ||= clean(a.ZIP_POSTAL);
  } else if (
    a.PARDAT3 === 'CND:CND' ||
    a.UNIT_NUM ||
    /\b(?:UNIT|APT|SUITE)\s*#?\w/.test(clean(a.LEGDAT1))
  )
    throw Error('Unverified unit');
  const places = {
    BRUNSWICK: ['31520', '31523', '31525'],
    'SEA ISLAND': ['31561'],
    'ST SIMONS ISLAND': ['31522'],
    'SAINT SIMONS ISLAND': ['31522'],
    'JEKYLL ISLAND': ['31527'],
    WAVERLY: ['31565'],
  };
  if (
    (city && !Object.hasOwn(places, city)) ||
    (zip && !(city ? places[city] : Object.values(places).flat()).includes(zip.slice(0, 5)))
  )
    throw Error('Inconsistent situs locality');
  const site = { ...address(number, name, type, city, zip, unit), county_name: 'Glynn' };
  const property = {
    parcel_identifier: id,
    property_legal_description_text: clean(a.LEGDAT1) || clean(a.LEGAL_DESC) || null,
    property_type: condo ? 'Condominium' : a.PARDAT3 === 'SFR:SFR' ? 'SingleFamily' : 'LandParcel',
  };
  if (/^R\d:Residential/i.test(a.PARDAT2)) property.property_usage_type = 'Residential';
  const zoning = [
    ...new Set([a.PARDAT1, a.ZONE_1, a.ZONE_2, a.ZONE_3, a.ZONE_4].map(clean).filter(Boolean)),
  ];
  if (zoning.length) property.zoning = zoning.join(', ');
  if (clean(a.SUBDNAME)) property.subdivision = clean(a.SUBDNAME);
  for (const [k, v] of [
    ['property_structure_built_year', a.DWELDAT2],
    ['property_effective_built_year', a.DWELDAT3],
  ]) {
    if (!v || v === '0') continue;
    if (!/^\d{4}$/.test(v) || Number(v) < 1600 || Number(v) > 2026) throw Error('Invalid building year');
    property[k] = Number(v);
  }
  if (a.DWELDAT4 && a.DWELDAT4 !== '0') {
    if (!/^[1-9]\d*$/.test(a.DWELDAT4)) throw Error('Invalid SFLA');
    property.livable_floor_area = a.DWELDAT4;
  }
  const polygons = condo
    ? []
    : feature.geometry.rings.map((ring) => {
        if (
          !Array.isArray(ring) ||
          ring.length < 4 ||
          JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
          ring.slice(1).reduce((sum, [x, y], i) => sum + (x - ring[i][0]) * (y + ring[i][1]), 0) <= 0
        )
          throw Error('Open, degenerate or interior ring');
        return ring.map(([x, y]) => point(x, y));
      });
  const coords = condo ? point(feature.geometry.x, feature.geometry.y) : interior(polygons[0]);
  const location = {
    ...coords,
    lot: clean(a.LOT_NUM) || null,
    block: clean(a.BLOCK_NUM) || null,
    range: null,
    section: null,
    township: null,
  };
  return { a, property, site, polygons, location, coords };
}
// A representative interior location on the parcel, not a rooftop geocode.
// Intersect the polygon at mid-latitude and use the widest inside interval.
function interior(polygon) {
  const ys = polygon.map((p) => p.latitude);
  const latitude = (Math.min(...ys) + Math.max(...ys)) / 2;
  const xs = [];
  for (let i = 1; i < polygon.length; i++) {
    const a = polygon[i - 1],
      b = polygon[i];
    if (a.latitude > latitude !== b.latitude > latitude)
      xs.push(
        a.longitude +
          ((b.longitude - a.longitude) * (latitude - a.latitude)) / (b.latitude - a.latitude),
      );
  }
  xs.sort((a, b) => a - b);
  if (!xs.length || xs.length % 2) throw Error('Invalid boundary intersections');
  let width = 0,
    longitude;
  for (let i = 0; i < xs.length; i += 2) {
    if (xs[i + 1] - xs[i] > width) {
      width = xs[i + 1] - xs[i];
      longitude = (xs[i] + xs[i + 1]) / 2;
    }
  }
  return point(longitude, latitude);
}

function assessment(a) {
  if (
    ![a.ASMT, a.ASMT1, a.ASMT2].every((v) => typeof v === 'string' && /^\d{1,13}$/.test(v)) ||
    +a.ASMT + +a.ASMT1 !== +a.ASMT2 ||
    +a.ASMT2 === 0
  )
    throw Error('Invalid digest valuation');
  return {
    tax_year: 2026,
    property_land_amount: +a.ASMT,
    property_building_amount: +a.ASMT1,
    property_market_value_amount: +a.ASMT2,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
}
function sale(a) {
  if (a.SALES === '' && a.SALES1 === '') return null;
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(a.SALES);
  if (!match || !/^\d{0,13}$/.test(a.SALES1)) throw Error('Incomplete sale');
  const date = match[3] + '-' + match[1].padStart(2, '0') + '-' + match[2].padStart(2, '0');
  if (
    date < '1800-01-01' ||
    date > '2026-12-31' ||
    ['1899-12-30', '1900-01-01'].includes(date) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw Error('Invalid sale date');
  return { ownership_transfer_date: date };
}
// Check consideration against both partitions of this digest. No other parcel
// rows are requested. Reject an inconsistent count, withhold shared amounts.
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
function count(data, own) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < (own ? 1 : 0)
  )
    throw Error('Invalid sale count');
  return data.count;
}
export async function handler(ctx) {
  const captures = ctx.input.captures.captures;
  const id = /^PARCEL_ID='(\d{2}-\d{5})'$/.exec(
    captures.find((c) => c.name === 'parcel')?.request?.multiValueQueryString?.where?.[0],
  )?.[1];
  if (!valid(id)) throw Error('Missing parcel query');
  const used = new Set();
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: [type, from, to].join('_') });
  async function read(name, url, expected) {
    const capture = captures.find((c) => c.name === name),
      request = capture?.request,
      q = request?.multiValueQueryString;
    const doc = ctx.input.capture_documents?.[name];
    if (
      !doc ||
      used.has(name) ||
      request?.method !== 'GET' ||
      request.url !== url ||
      Object.keys(request).some((k) => !['method', 'url', 'multiValueQueryString'].includes(k)) ||
      !q ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(
        (k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
      )
    )
      throw Error('Unexpected digest capture ' + name);
    used.add(name);
    const source = 'source_http_request_' + name;
    await ctx.writeJson(source, request);
    await link('source_http_request_has_source_document', source, doc);
    return JSON.parse(ctx.readCaptureBytes(name).toString());
  }
  const q = query(id);
  const main = await read('parcel', layers.parcel, q);
  const condo = !rows(main).length;
  const key = condo ? 'condo' : 'parcel';
  const { a, property, site, polygons, location, coords } = parcel(
    condo ? await read('condo', layers.condo, q) : main,
    id,
    condo,
  );
  async function write(type, data, suffix = '') {
    const name = type + suffix;
    await ctx.writeJson(name, data);
    await link(type + '_has_source_http_request', name, 'source_http_request_' + key);
    return name;
  }
  await write('property', property);
  await link('property_has_address', 'property', await write('normalized_address', site));
  await link('property_has_location', 'property', await write('location', location));
  const href =
    layers[key] +
    '?' +
    Object.entries(q)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27').replace(/\*/g, '%2A'))
      .join('&');
  await link(
    'property_has_file',
    'property',
    await write('file', {
      name: 'Glynn County GIS 2026 Tax Digest ' + id,
      original_url: href,
      file_format: null,
    }),
  );
  await link('property_has_tax', 'property', await write('tax', assessment(a)));
  const transfer = sale(a);
  if (transfer) {
    const priced = +a.SALES1 > 0;
    if (priced) {
      let total = 0;
      for (const partition of Object.keys(layers))
        total += count(
          await read(partition + 'count', layers[partition], countQuery(a)),
          key === partition,
        );
      if (
        total === 1 &&
        !/\b(?:MULTIPLE PARCELS|MULTI[- ]?PARCEL|INCLUDES PARCEL|WITH PARCEL)\b/.test(
          clean(a.LEGDAT1) + ' ' + clean(a.COMMENTS),
        )
      )
        transfer.purchase_price_amount = +a.SALES1;
    }
    await link('property_has_sales_history', 'property', await write('sales_history', transfer));
    if (priced)
      for (const partition of Object.keys(layers))
        await link(
          'sales_history_has_source_http_request',
          'sales_history',
          'source_http_request_' + partition + 'count',
        );
  }
  await link('property_has_parcel', 'property', await write('parcel', { parcel_identifier: id }));
  for (const [i, polygon] of polygons.entries())
    await link('parcel_has_geometry', 'parcel', await write('geometry', { polygon }, '_' + i));
  if (condo)
    await link('normalized_address_has_geometry', 'normalized_address', await write('geometry', coords));
  if (a.LEGDAT7 && +a.LEGDAT7 !== 0) {
    const size = +a.LEGDAT7;
    if (!/^\d+(?:\.\d+)?$/.test(a.LEGDAT7) || !(size > 0)) throw Error('Invalid lot size');
    await link(
      'property_has_lot',
      'property',
      await write('lot', {
        lot_type: size > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
        lot_size_acre: size,
        lot_area_sqft: Math.round(size * 43560),
        lot_length_feet: null,
        lot_width_feet: null,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      }),
    );
  }
  const structure = Object.fromEntries(
    [
      'architectural_style_type',
      'attachment_type',
      'exterior_wall_material_primary',
      'exterior_wall_material_secondary',
      'exterior_wall_condition',
      'exterior_wall_insulation_type',
      'flooring_material_primary',
      'flooring_material_secondary',
      'subfloor_material',
      'flooring_condition',
      'interior_wall_structure_material',
      'interior_wall_surface_material_primary',
      'interior_wall_surface_material_secondary',
      'interior_wall_finish_primary',
      'interior_wall_finish_secondary',
      'interior_wall_condition',
      'roof_covering_material',
      'roof_underlayment_type',
      'roof_structure_material',
      'roof_design_type',
      'roof_condition',
      'roof_age_years',
      'gutters_material',
      'gutters_condition',
      'roof_material_type',
      'foundation_type',
      'foundation_material',
      'foundation_waterproofing',
      'foundation_condition',
      'ceiling_structure_material',
      'ceiling_surface_material',
      'ceiling_insulation_type',
      'ceiling_height_average',
      'ceiling_condition',
      'exterior_door_material',
      'interior_door_material',
      'window_frame_material',
      'window_glazing_type',
      'window_operation_type',
      'window_screen_material',
      'primary_framing_material',
      'secondary_framing_material',
      'structural_damage_indicators',
    ].map((k) => [k, null]),
  );
  if (a.DWELDAT && /^\d+(?:\.\d+)?$/.test(a.DWELDAT) && +a.DWELDAT > 0)
    structure.number_of_stories = +a.DWELDAT;
  structure.architectural_style_type = { '01:Ranch': 'Ranch' }[a.DWELDAT1] ?? null;
  structure.foundation_type =
    { 'S:SLAB': 'Slab on Grade', 'C:CRAWL': 'Crawl Space' }[a.DWELDAT5] ?? null;
  structure.roof_material_type =
    { 'A:ASPHALT SHINGLE': 'Shingle', 'M:METAL': 'Metal' }[a.DWELDAT6] ?? null;
  structure.roof_design_type =
    { 'GB:GABLE': 'Gable', 'H:HIP': 'Hip', 'F:FLAT': 'Flat' }[a.DWELDAT8] ?? null;
  if (a.DWELDAT9 === 'W:W/W CARPET') structure.flooring_material_primary = 'Carpet';
  if (a.DWELDAT10 === 'D:Drywall') structure.interior_wall_surface_material_primary = 'Drywall';
  structure.exterior_wall_material_primary =
    { 'BR:BRICK': 'Brick', 'VL:VINYL SIDING': 'Vinyl Siding' }[a.DWELDAT11] ?? null;
  if (Object.values(structure).some((v) => v !== null))
    await link('property_has_structure', 'property', await write('structure', structure));
  const owner = clean(a.OWNDAT);
  if (
    !clean(a.OWNDAT1) &&
    /\b(?:LLC|CORP|LLP|LP|INC|LTD)\.?$/.test(owner) &&
    !/\b(?:ET AL|TRUST|HEIRS|ESTATE)\b|[;&/]/.test(owner)
  ) {
    await write('company', { name: owner, sunbiz_document_number: null });
    await link('company_has_property', 'company', 'property');
    const m = /^(\d+) (.+) ([A-Z]+)$/.exec(clean(a.OWNDAT2));
    if (m && !clean(a.OWNDAT3) && clean(a.OWNDAT4) && /^[A-Z]{2}$/.test(a.OWNDAT5) && a.OWNDAT6) {
      let mail;
      try {
        mail = address(m[1], m[2], m[3], clean(a.OWNDAT4), clean(a.OWNDAT6), '', a.OWNDAT5);
      } catch {
        /* Leave unsupported mailing formats in the capture. */
      }
      if (mail)
        await link(
          'company_has_mailing_address',
          'company',
          await write('normalized_address', mail, '_mail'),
        );
    }
  }

  if (used.size !== captures.length) throw Error('Unexpected extra captures');
}
