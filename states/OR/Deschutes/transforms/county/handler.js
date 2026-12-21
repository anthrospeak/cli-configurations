// Deschutes County Assessor, Taxlots. One service-level query, each table
// projected independently on the original map/tax lot. No party or mailing fields.
const source = 'taxlots';
const url =
  'https://services1.arcgis.com/znO8Hz1SuVVohYhZ/arcgis/rest/services/Taxlots/FeatureServer/query';
const projection = [
  [0, 'TAXLOT,TOWNSHIP,RANGE,SECTION'],
  [
    1,
    'TaxLot,Address,House_Number,Direction,Street_Name,Street_Type,Unit_Number,City,State,Zip,Subdivision,Block,Lot',
  ],
  [3, 'Taxlot,Land_Size_Acres,Stat_Class_Desc_1,Year_Built_1,Stat_Class_Desc_2,Year_Built_2'],
  [7, 'Taxlot,RMV_Land,RMV_Impr,RMV_Total,AV_Total'],
  [8, 'Taxlot,Book_Page_1,Sales_Date_1,Book_Page_2,Sales_Date_2'],
];
const valid = (id) => typeof id === 'string' && /^[0-9A-Z]{13}$/.test(id);
function request(id) {
  const defs = projection.map(([layerId, outFields]) => ({
    layerId,
    where: outFields.split(',')[0] + "='" + id + "'",
    outFields,
  }));
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      f: ['json'],
      returnGeometry: ['true'],
      outSR: ['4326'],
      layerDefs: [JSON.stringify(defs)],
    },
  };
}
function exact(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.layers) ||
    data.layers.length !== projection.length
  )
    return false;
  return projection.every(([layerId, fields], index) => {
    const layer = data.layers[index];
    if (
      layer?.id !== layerId ||
      layer.error ||
      layer.exceededTransferLimit ||
      !Array.isArray(layer.features) ||
      layer.features.length > 1
    )
      return false;
    if (!layer.features.length) return layerId !== 0;
    const a = layer.features[0]?.attributes;
    const keys = fields.split(',');
    return (
      a?.[keys[0]] === id &&
      Object.keys(a).length === keys.length &&
      keys.every((k) => Object.hasOwn(a, k))
    );
  });
}

const invalid = Symbol('invalid evidence');
function text(value) {
  if (value == null) return '';
  if (typeof value !== 'string' || /[\r\n]/.test(value)) throw invalid;
  return value.trim().replace(/ +/g, ' ').toUpperCase();
}
function matches(capture, expected, href) {
  const actual = capture.request,
    q = actual?.multiValueQueryString,
    wanted = expected.multiValueQueryString;
  if (
    !q ||
    actual.method !== 'GET' ||
    actual.url !== url ||
    Object.keys(actual).length !== 3 ||
    Object.keys(q).length !== Object.keys(wanted).length ||
    Object.keys(wanted).some((k) => JSON.stringify(q[k]) !== JSON.stringify(wanted[k]))
  )
    return false;
  const query = Object.entries(wanted)
    .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27'))
    .join('&');
  return typeof href === 'string' && href.replace(/\+/g, '%20') === url + '?' + query;
}
function address(line, city, zip, unit = '', expectedName = null) {
  const match = / (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line);
  if (match && unit && match[1] !== unit) throw invalid;
  const identifier = match?.[1] || unit || null;
  const words = (match ? line.slice(0, match.index) : line).split(' ');
  const number = words.shift(),
    direction = /^(N|S|W|E|NE|NW|SE|SW)$/;
  const pre = direction.test(words[0]) ? words.shift() : null;
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  const suffix =
    'Aly Ave Blvd Cir Ct Dr Hwy Ln Loop Pl Rd St Ter Trl Way Pkwy Path Sq Run Plz Xing Pass Pt Cmn Rdg Bnd Vw Hts Cres'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1));
  const hasType = words.join(' ') !== expectedName;
  if (hasType && !suffix) throw invalid;
  if (hasType) words.pop();
  const street = words.join(' ');
  if (
    !/[A-Z]/.test(street) ||
    !/^[1-9][0-9]{0,5}[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|UNKNOWN|UNNAMED|TBD|VACANT|NONE|NULL|LOT|UNIT|APT|STE|SUITE|BLDG|PO BOX|P O BOX|AND|[0-9]+)\b/.test(
      street,
    ) ||
    (identifier &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(identifier) ||
        /^(0+|UNKNOWN|NONE|TBD|NULL)$/.test(identifier))) ||
    (city && (!/^[A-Z][A-Z '-]*$/.test(city) || /^(UNKNOWN|NONE|NULL|TBD)$/.test(city))) ||
    (zip && !/^97\d{3}(-\d{4})?$/.test(zip))
  )
    throw invalid;
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: street,
    street_suffix_type: hasType ? suffix : null,
    street_post_directional_text: post,
    unit_identifier: identifier,
    route_number: null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    county_name: 'Deschutes',
    state_code: 'OR',
    country_code: 'US',
  };
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures)) return ctx.block('UNSUPPORTED_ARCHIVE');
  const [c] = archive.captures;
  if (
    archive.captures.length !== 1 ||
    c?.name !== source ||
    c.type !== 'json' ||
    c.path !== 'captures/' + source + '.json'
  )
    return ctx.reject('INVALID_CAPTURE_SET');
  if (!ctx.input.capture_documents?.[source]) return ctx.block('EMBED_CAPTURES_REQUIRED');
  const raw = await ctx.readCapture(source);
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return ctx.reject('INVALID_JSON');
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return ctx.retry('SOURCE_TEMPORARY');
  const entities = [],
    links = [];
  const link = (type, from, to) => links.push({ name: 'rel_' + from + '_' + to, type, from, to });
  function add(type, value, paths, name = type) {
    entities.push({ name, value, paths });
    link(type + '_has_source_http_request', name, 'source_http_request');
    return name;
  }
  let reason;
  try {
    reason = prepareRecord({ data, archive, c, parcel: ctx.input.parcel, add, link });
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_SOURCE_EVIDENCE');
    throw e;
  }
  if (reason) return ctx.skip(reason);
  link(
    'source_http_request_has_source_document',
    'source_http_request',
    ctx.input.capture_documents[source],
  );
  for (const { name, value, paths } of entities) {
    for (const [field, path] of Object.entries(paths))
      if (value[field] != null) ctx.map(source, path, { entity: name, field });
  }
  await ctx.writeJson('source_http_request', c.request);
  for (const { name, value } of entities) await ctx.writeJson(name, value);
  for (const rel of links) await ctx.writeRelationship(rel);
}

// ArcGIS outer rings are clockwise. Do not publish holes as standalone parcels.
function boundaries(data) {
  const rings = data.features[0].geometry?.rings;
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length
  )
    return null;
  const polygons = [];
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          !p.every(Number.isFinite) ||
          p[0] < -122.1 ||
          p[0] > -119.8 ||
          p[1] < 43.5 ||
          p[1] > 44.5,
      ) ||
      ring[0].join() !== ring.at(-1).join()
    )
      return null;
    let area = 0;
    for (let i = 1; i < ring.length; i++)
      area += (ring[i][0] - ring[i - 1][0]) * (ring[i][1] + ring[i - 1][1]);
    if (area <= 0) return null;
    polygons.push(ring.map(([longitude, latitude]) => ({ longitude, latitude })));
  }
  return polygons;
}
function interior(polygon) {
  let lo = Infinity,
    hi = -Infinity;
  for (const p of polygon) {
    lo = Math.min(lo, p.latitude);
    hi = Math.max(hi, p.latitude);
  }
  const latitude = (lo + hi) / 2;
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
  if (!xs.length || xs.length % 2) return null;
  let width = 0,
    longitude;
  for (let i = 0; i < xs.length; i += 2) {
    if (xs[i + 1] - xs[i] > width) {
      width = xs[i + 1] - xs[i];
      longitude = (xs[i] + xs[i + 1]) / 2;
    }
  }
  return width > 0 ? { longitude, latitude } : null;
}

function path(id, key) {
  return ['layers', projection.findIndex(([n]) => n === id), 'features', 0, 'attributes', key];
}
function prepareRecord({ data, archive, c, parcel, add, link }) {
  const id = data?.layers?.[0]?.features?.[0]?.attributes?.TAXLOT;
  if (
    !exact(data, id) ||
    !matches(c, request(id), archive.sourceUrl) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    (parcel != null && parcel.parcel_identifier !== id)
  )
    throw invalid;
  const [lot, account, improvement, roll, sales] = data.layers.map(
    (l) => l.features[0]?.attributes,
  );
  if (!account || !text(account.Address)) return 'NO_SITUS';
  const rawUnit = text(account.Unit_Number);
  if (/^(?:APT|STE|UNIT|SUITE|#)$/.test(rawUnit)) throw invalid;
  const unit = rawUnit.replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '');
  const site = address(
    text(account.Address),
    text(account.City),
    text(account.Zip),
    unit,
    text(account.Street_Name),
  );
  // Direction can be blank even when the complete address has a prefix.
  if (
    (text(account.State) && !['OR', 'OREGON'].includes(text(account.State))) ||
    site.street_number !== text(account.House_Number) ||
    site.street_name !== text(account.Street_Name) ||
    text(site.street_suffix_type) !== text(account.Street_Type) ||
    (text(account.Direction) && text(account.Direction) !== site.street_pre_directional_text)
  )
    throw invalid;
  const polygons = boundaries(data.layers[0]);
  const point = polygons && interior(polygons[0]);
  if (!point) throw invalid;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  };
  if (text(account.Subdivision)) property.subdivision = text(account.Subdivision);
  // Keep the parcel as the subject when there are multiple improvements.
  const single =
    improvement && !text(improvement.Year_Built_2) && !text(improvement.Stat_Class_Desc_2);
  const year = text(improvement?.Year_Built_1);
  if (
    single &&
    /^(18|19|20)\d\d$/.test(year) &&
    /^(ONE|TWO|THREE) STORY( WITH (ATTIC|BASEMENT))?$/.test(text(improvement.Stat_Class_Desc_1))
  ) {
    property.property_structure_built_year = Number(year);
    property.property_type = 'Building';
  }
  add('property', property, {
    parcel_identifier: path(0, 'TAXLOT'),
    property_type:
      property.property_type === 'Building' ? path(3, 'Stat_Class_Desc_1') : path(0, 'TAXLOT'),
    property_structure_built_year: path(3, 'Year_Built_1'),
    subdivision: path(1, 'Subdivision'),
  });
  const location = {
    ...point,
    township: text(lot.TOWNSHIP) || null,
    range: text(lot.RANGE) || null,
    section: text(lot.SECTION) || null,
    block: text(account.Block) || null,
    lot: text(account.Lot) || null,
  };
  const ring = ['layers', 0, 'features', 0, 'geometry', 'rings', 0];
  link(
    'property_has_location',
    'property',
    add('location', location, {
      latitude: ring,
      longitude: ring,
      township: path(0, 'TOWNSHIP'),
      range: path(0, 'RANGE'),
      section: path(0, 'SECTION'),
      block: path(1, 'Block'),
      lot: path(1, 'Lot'),
    }),
  );
  const fields = {
    street_number: 'House_Number',
    street_name: 'Street_Name',
    street_suffix_type: 'Street_Type',
    street_pre_directional_text: 'Address',
    street_post_directional_text: 'Address',
    unit_identifier: unit ? 'Unit_Number' : 'Address',
    city_name: 'City',
    postal_code: 'Zip',
    plus_four_postal_code: 'Zip',
  };
  const paths = Object.fromEntries(Object.entries(fields).map(([field, k]) => [field, path(1, k)]));
  link('property_has_address', 'property', add('normalized_address', site, paths));
  link(
    'property_has_file',
    'property',
    add(
      'file',
      { name: 'Deschutes County Assessor taxlot ' + id, original_url: archive.sourceUrl },
      { name: path(0, 'TAXLOT') },
    ),
  );
  return publish({ id, polygons, improvement, single, roll, sales, add, link });
}

function publish({ id, polygons, improvement, single, add, link }) {
  link(
    'property_has_parcel',
    'property',
    add('parcel', { parcel_identifier: id }, { parcel_identifier: path(0, 'TAXLOT') }),
  );
  for (const [i, polygon] of polygons.entries()) {
    link(
      'parcel_has_geometry',
      'parcel',
      add(
        'geometry',
        { polygon },
        { polygon: ['layers', 0, 'features', 0, 'geometry', 'rings', i] },
        'geometry_' + i,
      ),
    );
  }
  const acres = improvement?.Land_Size_Acres;
  if (acres != null && (!Number.isFinite(acres) || acres < 0)) throw invalid;
  if (acres > 0) {
    const lot = {
      lot_size_acre: acres,
      lot_area_sqft: null,
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
    };
    link(
      'property_has_lot',
      'property',
      add('lot', lot, {
        lot_size_acre: path(3, 'Land_Size_Acres'),
        lot_type: path(3, 'Land_Size_Acres'),
      }),
    );
  }
  const stories =
    single &&
    new Map([
      ['ONE STORY', 1],
      ['TWO STORY', 2],
      ['THREE STORY', 3],
    ]).get(text(improvement.Stat_Class_Desc_1));
  if (stories) {
    const structure = {
      number_of_stories: stories,
      architectural_style_type: null,
      attachment_type: null,
      exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null,
      exterior_wall_condition: null,
      exterior_wall_insulation_type: null,
      flooring_material_primary: null,
      flooring_material_secondary: null,
      subfloor_material: null,
      flooring_condition: null,
      interior_wall_structure_material: null,
      interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null,
      interior_wall_finish_primary: null,
      interior_wall_finish_secondary: null,
      interior_wall_condition: null,
      roof_covering_material: null,
      roof_underlayment_type: null,
      roof_structure_material: null,
      roof_design_type: null,
      roof_condition: null,
      roof_age_years: null,
      gutters_material: null,
      gutters_condition: null,
      roof_material_type: null,
      foundation_type: null,
      foundation_material: null,
      foundation_waterproofing: null,
      foundation_condition: null,
      ceiling_structure_material: null,
      ceiling_surface_material: null,
      ceiling_insulation_type: null,
      ceiling_height_average: null,
      ceiling_condition: null,
      exterior_door_material: null,
      interior_door_material: null,
      window_frame_material: null,
      window_glazing_type: null,
      window_operation_type: null,
      window_screen_material: null,
      primary_framing_material: null,
      secondary_framing_material: null,
      structural_damage_indicators: null,
    };
    link(
      'property_has_structure',
      'property',
      add('structure', structure, { number_of_stories: path(3, 'Stat_Class_Desc_1') }),
    );
  }
}
