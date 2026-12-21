// Assessor-linked Grady County GIS. Layer 15 defines both 1:N relations
// on the exact, formatted Parcel_ID, named Parcel_Number in the tables.
const service =
  'https://www.efsedge.com/arcgisportalb/sharing/servers/77f78b4617014bc19ea67add010d82d6/rest/services/Grady_OK/Grady_OK_Vector/MapServer/';
const p = 'Grady_OK.DBO.Parcels.';
const g = 'Grady_OK.DBO.GIS_Out.';
const fields = {
  parcel: [
    p + 'Parcel_ID',
    p + 'GIS_Acres',
    p + 'Physical_Address',
    ...'COUNTYFIPS PARCELID PARCELLGL ADRNUM PREDIR PSTRNAM PSTRTYPE PSUFDIR ADRCITY ADRLABEL ADRZIP5 SUBDIV STR LOT BLOCK ASSESSVAL IMPVALUE LANDVALUE TOTALVALUE'
      .split(' ')
      .map((k) => g + k),
  ],
  sections: [
    'Parcel_Number',
    'Structure_Type',
    'Section_Type',
    'Year_Built',
    'Design_Type',
    'Roof_Type',
  ],
  deeds: ['Parcel_Number', 'Sale_Date', 'File_Date', 'Book', 'Page', 'Deed_Type_ID'],
};
const layers = { parcel: 15, sections: 61, deeds: 60 };
const valid = (id) =>
  typeof id === 'string' &&
  /^[A-Z0-9]{4}-[A-Z0-9]{2}-[A-Z0-9]{3}-[A-Z0-9]{3}-[A-Z0-9]-[A-Z0-9]{3}-[A-Z0-9]{2}$/.test(id) &&
  /[1-9A-Z]/.test(id);
function request(name, id) {
  const parcel = name === 'parcel';
  return {
    method: 'GET',
    url: service + layers[name] + '/query',
    multiValueQueryString: {
      f: ['json'],
      where: [(parcel ? p + 'Parcel_ID' : 'Parcel_Number') + "='" + id + "'"],
      outFields: [fields[name].join(',')],
      returnGeometry: [String(parcel)],
      ...(parcel ? { outSR: ['4326'] } : {}),
      resultRecordCount: [parcel ? '2' : '200'],
    },
  };
}
function complete(name, d, id) {
  const parcel = name === 'parcel';
  if (
    !d ||
    d.error ||
    d.exceededTransferLimit ||
    !Array.isArray(d.features) ||
    (parcel
      ? d.features.length !== 1 ||
        d.geometryType !== 'esriGeometryPolygon' ||
        d.spatialReference?.wkid !== 4326
      : d.features.length >= 200)
  )
    return false;
  return d.features.every((row) => {
    const a = row?.attributes;
    return (
      a &&
      Object.keys(a).length === fields[name].length &&
      fields[name].every((k) => Object.hasOwn(a, k)) &&
      (parcel
        ? a[p + 'Parcel_ID'] === id && a[g + 'PARCELID'] === id && a[g + 'COUNTYFIPS'] === '40051'
        : a.Parcel_Number === id)
    );
  });
}
const text = (value) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');
function address(a) {
  const num = a.ADRNUM,
    name = text(a.PSTRNAM),
    city = text(a.ADRCITY);
  const pre = text(a.PREDIR),
    post = text(a.PSUFDIR),
    type = text(a.PSTRTYPE);
  const zip = a.ADRZIP5;
  const suffix =
    'St Ave Rd Blvd Dr Ln Ct Way Ter Cir Pl Hwy Trl Pkwy Loop Sq Aly Cv Xing Bnd Pt Rdg'
      .split(' ')
      .find((s) => s.toUpperCase() === type);
  const invalid =
    /\b(?:UNKNOWN|NO ADDRESS|UNNAMED|UNASSIGNED|UNAVAILABLE|VACANT|NULL|NONE|REDACTED|TBD|MULTIPLE|VARIOUS|UNK|P O BOX|PO BOX|APT|SUITE|UNIT|BLDG|LOT|STE|TEST|X+)\b/;
  const line = [num, pre, name, type, post].filter(Boolean).join(' ');
  if (
    !Number.isSafeInteger(num) ||
    !/^[1-9]\d{0,5}$/.test(String(num)) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    [name, city].some((v) => invalid.test(v.replaceAll('.', ''))) ||
    [pre, post].some((d) => d && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(d)) ||
    (type && !suffix) ||
    (zip !== 0 && zip !== null && (!Number.isInteger(zip) || !/^73\d{3}$/.test(String(zip)))) ||
    text(a.ADRLABEL) !== line ||
    !['', '0', line].includes(text(a.Physical_Address))
  )
    return null;
  const route = /^(?:COUNTY ROAD|COUNTY STREET|STATE HIGHWAY|US HIGHWAY|HIGHWAY) (\d+[A-Z]?)$/.exec(
    name,
  );
  if (!route && /\b\d+\b/.test(name)) return null;
  return {
    street_number: String(num),
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix ?? null,
    street_post_directional_text: post || null,
    unit_identifier: null,
    route_number: route?.[1] ?? null,
    city_name: city,
    postal_code: zip ? String(zip) : null,
    plus_four_postal_code: null,
    county_name: 'Grady',
    state_code: 'OK',
    country_code: 'US',
  };
}
export async function handler(ctx) {
  const archive = ctx.input.captures;
  const list = archive?.captures;
  if (
    !Array.isArray(list) ||
    list.length !== 3 ||
    Object.keys(layers).some((n) => !list.some((c) => c?.name === n))
  )
    return ctx.reject('INVALID_CAPTURE_SET');
  const requests = Object.fromEntries(list.map((c) => [c.name, c.request]));
  const id = /^Grady_OK\.DBO\.Parcels\.Parcel_ID='([A-Z0-9-]+)'$/.exec(
    requests.parcel?.multiValueQueryString?.where?.[0],
  )?.[1];
  if (!valid(id) || (archive.request_identifier != null && archive.request_identifier !== id))
    return ctx.reject('INVALID_PARCEL_ID');
  const data = {};
  for (const name of Object.keys(layers)) {
    const req = requests[name],
      expected = request(name, id),
      query = req?.multiValueQueryString;
    if (
      req?.url !== expected.url ||
      req.method !== 'GET' ||
      Object.keys(req).length !== 3 ||
      !query ||
      Object.keys(query).length !== Object.keys(expected.multiValueQueryString).length ||
      Object.entries(expected.multiValueQueryString).some(
        ([k, v]) => JSON.stringify(query[k]) !== JSON.stringify(v),
      )
    )
      return ctx.reject('INVALID_GIS_REQUEST');
    if (!ctx.input.capture_documents?.[name]) return ctx.block('EMBED_CAPTURES_REQUIRED');
    const raw = await ctx.readCapture(name);
    try {
      data[name] = JSON.parse(raw);
    } catch (e) {
      if (e instanceof SyntaxError) return ctx.reject('INVALID_CAPTURE_JSON');
      throw e;
    }
    if ([429, 502, 503, 504].includes(data[name]?.error?.code)) return ctx.retry('GIS_UNAVAILABLE');
    if (!complete(name, data[name], id)) return ctx.reject('INCOMPLETE_GIS_RESPONSE');
  }
  const parcel = data.parcel.features[0];
  const a = Object.fromEntries(
    Object.entries(parcel.attributes).map(([k, v]) => [k.split('.').pop(), v]),
  );
  if (
    Object.entries(a).some(
      ([k, v]) =>
        v !== null &&
        ![
          'ADRNUM',
          'ADRZIP5',
          'GIS_Acres',
          'ASSESSVAL',
          'IMPVALUE',
          'LANDVALUE',
          'TOTALVALUE',
        ].includes(k) &&
        (typeof v !== 'string' || /[\r\n]/.test(v)),
    )
  )
    return ctx.reject('INVALID_PARCEL_FIELDS');
  const site = address(a);
  if (!site) return ctx.reject('INVALID_OR_CONFLICTING_SITUS');
  const survey = /^S(0[1-9]|[12]\d|3[0-6])-T(\d{2}[NS])-R(\d{2}[EW])$/.exec(text(a.STR));
  const legal = a.PARCELLGL?.trim() || null;
  const location = {
    section: survey?.[1] ?? null,
    township: survey?.[2] ?? null,
    range: survey?.[3] ?? null,
    lot: /\b(?:LOTS|LTS)\b/i.test(legal) ? null : text(a.LOT) || null,
    block: /\b(?:BLOCKS|BLKS)\b/i.test(legal) ? null : text(a.BLOCK) || null,
  };
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  };
  if (text(a.SUBDIV)) property.subdivision = a.SUBDIV.trim();
  const sections = data.sections.features.map((f) => f.attributes);
  if (sections.some((row) => Object.values(row).some((v) => v !== null && typeof v !== 'string')))
    return ctx.reject('INVALID_SECTION_FIELDS');
  const homes = sections.filter((r) => r.Section_Type === 'Main Home');
  const home = homes[0],
    index = sections.indexOf(home);
  if (homes.length > 1) return ctx.reject('AMBIGUOUS_MAIN_HOME');
  if (home) {
    property.property_usage_type = 'Residential';
    if (home.Structure_Type === 'Single-Family Residence') property.property_type = 'SingleFamily';
    if (text(home.Year_Built) && home.Year_Built !== '0') {
      if (!/^(?:1[0-9]{3}|20[0-9]{2})$/.test(home.Year_Built))
        return ctx.reject('INVALID_BUILD_YEAR');
      property.property_structure_built_year = Number(home.Year_Built);
    }
  }
  // ASSESSVAL is explicit. TOTALVALUE reconciles the components but has
  // no market-value designation. Neither an assessment year nor a bill is shown.
  const amounts = [a.ASSESSVAL, a.LANDVALUE, a.IMPVALUE, a.TOTALVALUE];
  if (amounts.some((v) => v !== null && (!Number.isSafeInteger(v) || v < 0)))
    return ctx.reject('INVALID_VALUATION');
  if (!amounts.includes(null) && a.LANDVALUE + a.IMPVALUE !== a.TOTALVALUE)
    return ctx.reject('CONFLICTING_VALUATION');
  const assessment =
    a.ASSESSVAL > 0
      ? {
          tax_year: null,
          property_assessed_value_amount: a.ASSESSVAL,
          property_building_amount: null,
          monthly_tax_amount: null,
          period_start_date: null,
          period_end_date: null,
        }
      : null;
  if (assessment && a.TOTALVALUE > 0 && a.LANDVALUE !== null && a.IMPVALUE !== null) {
    assessment.property_land_amount = a.LANDVALUE;
    assessment.property_building_amount = a.IMPVALUE;
  }
  // Read the entire related table for this parcel. File_Date is not Sale_Date.
  // The source does not establish parcel-specific consideration.
  const events = [],
    books = new Map();
  for (const [i, row] of data.deeds.features.entries()) {
    const { Sale_Date, Book, Page, Deed_Type_ID } = row.attributes;
    if ([Book, Page, Deed_Type_ID].some((v) => v !== null && typeof v !== 'string'))
      return ctx.reject('INVALID_DEED_REFERENCE');
    if (Sale_Date === null) continue;
    if (
      !Number.isSafeInteger(Sale_Date) ||
      Sale_Date % 86400000 !== 0 ||
      Sale_Date < Date.UTC(1800, 0, 1) ||
      Sale_Date >= Date.UTC(2100, 0, 1)
    )
      return ctx.reject('INVALID_SALE_DATE');
    const date = new Date(Sale_Date).toISOString().slice(0, 10);
    if (['1899-12-30', '1900-01-01', '1970-01-01'].includes(date))
      return ctx.reject('AMBIGUOUS_SALE_DATE');
    const book = text(Book),
      page = text(Page);
    const ref =
      /^\d+$/.test(book) && !/^0+$/.test(book) && /^\d+$/.test(page) && !/^0+$/.test(page)
        ? { book, page }
        : {};
    if (ref.book) {
      const key = book + '/' + page;
      if (books.has(key) && books.get(key) !== date) return ctx.reject('CONFLICTING_DEED_DATES');
      books.set(key, date);
    }
    const kind = {
      'WD - WARRANTY DEED': 'Warranty Deed',
      'JT - JOINT TENANT WD': 'Joint Tenancy Deed',
      'QC - QUIT CLAIM DEED': 'Quitclaim Deed',
      'SW - SPECIAL WARRANTY DEED': 'Special Warranty Deed',
    }[Deed_Type_ID];
    if (kind) ref.deed_type = kind;
    events.push({ date, ref, i });
  }
  events.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : x.i - y.i));
  const acres = a.GIS_Acres;
  if (acres !== null && (!Number.isFinite(acres) || acres < 0))
    return ctx.reject('INVALID_ACREAGE');
  const geometry = parcel.geometry;
  // Parcel layer extent rounded outward in WGS84.
  const rings = geometry?.rings;
  if (!Array.isArray(rings) || !rings.length) return ctx.reject('MISSING_BOUNDARY');
  let hasHole = false,
    hasExterior = false;
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some(
        (p) =>
          !Array.isArray(p) ||
          p.length !== 2 ||
          !Number.isFinite(p[0]) ||
          !Number.isFinite(p[1]) ||
          p[0] < -98.13 ||
          p[0] > -97.42 ||
          p[1] < 34.62 ||
          p[1] > 35.4,
      ) ||
      JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
      new Set(ring.map((p) => p.join())).size < 3
    )
      return ctx.reject('INVALID_BOUNDARY');
    // ArcGIS exterior rings run clockwise. Translate before summing to limit cancellation.
    const [x, y] = ring[0];
    let area = 0;
    for (let i = 1; i < ring.length; i++)
      area += (ring[i - 1][0] - x) * (ring[i][1] - y) - (ring[i][0] - x) * (ring[i - 1][1] - y);
    if (!area) return ctx.reject('DEGENERATE_BOUNDARY');
    if (area > 0) hasHole = true;
    else hasExterior = true;
  }
  if (!hasExterior) return ctx.reject('INVALID_BOUNDARY');
  const trace = (name, i, key, entity, field) =>
    ctx.map(name, ['features', i, 'attributes', key], { entity, field });
  const mapParcel = (k, entity, field) =>
    trace('parcel', 0, (k === 'Parcel_ID' || k === 'GIS_Acres' ? p : g) + k, entity, field);
  mapParcel('Parcel_ID', 'property', 'parcel_identifier');
  if (legal) mapParcel('PARCELLGL', 'property', 'property_legal_description_text');
  if (property.subdivision) mapParcel('SUBDIV', 'property', 'subdivision');
  for (const [field, k] of Object.entries({
    street_number: 'ADRNUM',
    street_name: 'PSTRNAM',
    street_pre_directional_text: 'PREDIR',
    street_post_directional_text: 'PSUFDIR',
    street_suffix_type: 'PSTRTYPE',
    route_number: 'PSTRNAM',
    city_name: 'ADRCITY',
    postal_code: 'ADRZIP5',
    county_name: 'COUNTYFIPS',
    state_code: 'COUNTYFIPS',
    country_code: 'COUNTYFIPS',
  }))
    if (site[field]) mapParcel(k, 'normalized_address', field);
  for (const [k, v] of Object.entries(location))
    if (v) mapParcel(k === 'lot' || k === 'block' ? k.toUpperCase() : 'STR', 'location', k);
  if (home) {
    trace('sections', index, 'Section_Type', 'property', 'property_usage_type');
    if (property.property_type === 'SingleFamily')
      trace('sections', index, 'Structure_Type', 'property', 'property_type');
    if (property.property_structure_built_year)
      trace('sections', index, 'Year_Built', 'property', 'property_structure_built_year');
  }
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  async function put(type, attrs, source = 'parcel', tag = '') {
    const name = type + tag;
    await ctx.writeJson(name, attrs);
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source);
    return name;
  }
  for (const name of Object.keys(layers)) {
    const req = 'source_http_request_' + name;
    await ctx.writeJson(req, requests[name]);
    await link('source_http_request_has_source_document', req, ctx.input.capture_documents[name]);
  }
  await put('property', property);
  if (home)
    await link('property_has_source_http_request', 'property', 'source_http_request_sections');
  await link('property_has_address', 'property', await put('normalized_address', site));
  if (Object.values(location).some(Boolean))
    await link('property_has_location', 'property', await put('location', location));
  for (const name of Object.keys(layers)) {
    const req = requests[name];
    const original_url =
      req.url +
      '?' +
      Object.entries(req.multiValueQueryString)
        .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
        .join('&');
    await link(
      'property_has_file',
      'property',
      await put(
        'file',
        { name: 'Grady County GIS ' + name + ' ' + id, original_url, file_format: null },
        name,
        '_' + name,
      ),
    );
  }
  await link('property_has_parcel', 'property', await put('parcel', { parcel_identifier: id }));
  // One geometry per disjoint exterior. Keep polygons with holes in the
  // original evidence only, as the schema cannot encode a cutout.
  if (!hasHole)
    for (const [i, ring] of rings.entries()) {
      ctx.map('parcel', ['features', 0, 'geometry', 'rings', i], {
        entity: 'geometry_' + i,
        field: 'polygon',
      });
      const polygon = ring.map(([longitude, latitude]) => ({ longitude, latitude }));
      await link(
        'parcel_has_geometry',
        'parcel',
        await put('geometry', { polygon }, 'parcel', '_' + i),
      );
    }

  if (acres > 0) {
    for (const f of ['lot_size_acre', 'lot_area_sqft', 'lot_type'])
      mapParcel('GIS_Acres', 'lot', f);
    await link(
      'property_has_lot',
      'property',
      await put('lot', {
        lot_size_acre: acres,
        lot_area_sqft: Math.round(acres * 43560) || null,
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
      }),
    );
  }
  mapParcel('Parcel_ID', 'parcel', 'parcel_identifier');
  if (home) {
    const roof = ['Gable', 'Hip', 'Flat', 'Mansard', 'Gambrel', 'Shed', 'Saltbox', 'Dome'].includes(
      home.Roof_Type,
    )
      ? home.Roof_Type
      : null;
    const design = [
      'Contemporary',
      'Victorian',
      'Ranch',
      'Craftsman',
      'Tudor',
      'Colonial',
      'Farmhouse',
    ].includes(home.Design_Type)
      ? home.Design_Type
      : null;
    if (roof || design) {
      const structure = {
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
      structure.roof_design_type = roof;
      structure.architectural_style_type = design;
      if (roof) trace('sections', index, 'Roof_Type', 'structure', 'roof_design_type');
      if (design) trace('sections', index, 'Design_Type', 'structure', 'architectural_style_type');
      await link(
        'property_has_structure',
        'property',
        await put('structure', structure, 'sections'),
      );
    }
  }
  if (assessment) {
    mapParcel('ASSESSVAL', 'tax', 'property_assessed_value_amount');
    if (assessment.property_building_amount !== null) {
      mapParcel('LANDVALUE', 'tax', 'property_land_amount');
      mapParcel('IMPVALUE', 'tax', 'property_building_amount');
    }
    await link('property_has_tax', 'property', await put('tax', assessment));
  }
  // Distinct instruments can share a transfer date. The sale entity has
  // only a date, so retain each separate deed link in County.
  const sales = new Map();
  for (const { date, ref, i } of events) {
    let sale = sales.get(date);
    if (!sale) {
      sale = await put(
        'sales_history',
        { ownership_transfer_date: date },
        'deeds',
        '_' + sales.size,
      );
      await link('property_has_sales_history', 'property', sale);
      sales.set(date, sale);
    }
    trace('deeds', i, 'Sale_Date', sale, 'ownership_transfer_date');
    if (Object.keys(ref).length) {
      const deed = await put('deed', ref, 'deeds', '_' + i);
      for (const [key, field] of [
        ['Book', 'book'],
        ['Page', 'page'],
        ['Deed_Type_ID', 'deed_type'],
      ])
        if (ref[field]) trace('deeds', i, key, deed, field);
      await link('sales_history_has_deed', sale, deed);
      await link('deed_has_file', deed, 'file_deeds');
    }
  }
}
