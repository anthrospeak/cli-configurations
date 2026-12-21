// Greene County PIN is the exact key published by Springfield GIS.
// Unprefixed address columns (including STATECODE) are owner data.
const fields = [
  'PIN',
  'DPIN',
  'PropAdr',
  'L_ADRNO',
  'L_ADRDIR',
  'L_ADRSTR',
  'L_ADRSUF',
  'L_CITYNAME',
  'L_ZIP1',
  'L_ZIP2',
  'LegalCombo',
  'SECTION',
  'TOWNSHIP',
  'RANGE',
  'SUBDIV',
  'CLASS',
  'LUC',
  'YRBLT',
  'SFLA',
  'ACRES',
  'SF',
  'DEPTH',
  'FRONACT',
  'SALEDT',
  'SALES_INST',
  'BOOK',
  'PAGE',
  'P_VALASM3',
  'P_VALAPR3',
  'TOTLAND',
  'TOTBLDG',
  'TOTASDLAND',
  'TOTASDBLDG',
]
const pin = (id) => typeof id === 'string' && /^88(?!0{10})\d{10}$/.test(id)
function request(id) {
  return {
    url: 'https://maps.springfieldmo.gov/arcgis/rest/services/Maps/GisViewer/MapServer/66/query',
    method: 'GET',
    multiValueQueryString: {
      where: [`PIN='${id}'`],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
function exact(d, id) {
  const a = d?.features?.[0]?.attributes
  return (
    !d?.error &&
    !d?.exceededTransferLimit &&
    Array.isArray(d?.features) &&
    d.features.length === 1 &&
    a?.PIN === id &&
    a.DPIN ===
      [id.slice(2, 4), id.slice(4, 6), id.slice(6, 9), id.slice(9)].join('-') &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  )
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0]).replace(/%20/g, '+').replace(/'/g, '%27'),
      )
      .join('&')
  )
}
function matches(req, id) {
  const expected = request(id),
    q = req?.multiValueQueryString,
    fields = expected.multiValueQueryString
  return (
    req?.method === 'GET' &&
    req.url === expected.url &&
    req.headers == null &&
    req.body == null &&
    req.json == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.entries(fields).every(
      ([k, v]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[0],
    )
  )
}
const clean = (v) => v?.trim().replace(/\s+/g, ' ').toUpperCase() || ''
const placeholder =
  /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|TBD|NONE|NULL|UNAVAILABLE|BOX|VACANT|VARIOUS|MULTIPLE|NO ADDRESS|LOT|UNDEFINED|UNKN|ADDRESS|N A|NA)\b/
function writer(ctx, req, name) {
  const source = 'source_http_request_' + name
  let n = 0
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: 'rel_' + ++n })
  const trace = (k, entity, field) =>
    ctx.map(name, ['features', 0, 'attributes', k], { entity, field })
  async function put(type, value, key = type) {
    await ctx.writeJson(key, value)
    await link(type + '_has_source_http_request', key, source)
    return key
  }
  async function begin() {
    await ctx.writeJson(source, req)
    await link(
      'source_http_request_has_source_document',
      source,
      ctx.input.capture_documents[name],
    )
  }
  return { link, put, trace, begin }
}
function site(a) {
  const name = clean(a.L_ADRSTR),
    dir = clean(a.L_ADRDIR),
    suffix = clean(a.L_ADRSUF)
  const city = clean(a.L_CITYNAME),
    zip = clean(a.L_ZIP1),
    plus = clean(a.L_ZIP2)
  if (
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    placeholder.test(name) ||
    /^0+$/.test(name) ||
    /\b(?:N|NE|E|SE|S|SW|W|NW|UNIT|APT|STE|SUITE|BLDG|AND)\b/.test(name)
  )
    return null
  if (dir && !/^(?:N|NE|E|SE|S|SW|W|NW)$/.test(dir)) return null
  if (
    suffix &&
    !/^(?:AVE|BLVD|CIR|CT|DR|LN|PL|RD|ST|TER|TRL|WAY|HWY|PKWY|LOOP|SQ|PLZ|XING|CV|PT|PATH|RUN|WALK|EXPY|PASS|ALY|BND|RDG|HTS|VW|HOLW|TRCE)$/.test(
      suffix,
    )
  )
    return null
  const line = [a.L_ADRNO, dir, name, suffix].filter(Boolean).join(' ')
  if (
    clean(a.PropAdr) !== line ||
    /\b(?:UNITS?|CONDO|CONDOMINIUM|APT|SUITE)\b/.test(clean(a.LegalCombo)) ||
    ['450', '550'].includes(a.LUC)
  )
    return null
  if (city && (!/^[A-Z][A-Z '-]+$/.test(city) || placeholder.test(city)))
    return null
  if (
    (zip && !/^65\d{3}$/.test(zip)) ||
    (plus && (!zip || !/^\d{4}$/.test(plus)))
  )
    return null
  // The Greene County layer and WGS84 boundary establish jurisdiction.
  // GREENE COUNTY is not a city. No owner address or postal inference.
  return {
    country_code: 'US',
    state_code: 'MO',
    county_name: 'Greene',
    city_name: city === 'GREENE COUNTY' ? null : city || null,
    postal_code: zip || null,
    plus_four_postal_code: plus || null,
    street_number: String(a.L_ADRNO),
    street_name: name,
    street_pre_directional_text: dir || null,
    street_post_directional_text: null,
    street_suffix_type: suffix
      ? suffix[0] + suffix.slice(1).toLowerCase()
      : null,
    unit_identifier: null,
    route_number: null,
  }
}
// Springfield's WS4_GCA_LUC domain. Vacant codes with positive
// improvement evidence do not establish either vacancy or a dwelling.
function propertyType(a) {
  const code = clean(a.LUC)
  if (/^51[0-5]$/.test(code)) return 'SingleFamily'
  if (/^52[0-5]$/.test(code)) return '2Units'
  if (/^53[0-4]$/.test(code)) return '3Units'
  if (code === '535') return '4Units'
  if (/^(?:53[6-8]|40[1-3])$/.test(code)) return 'Apartment'
  if (code === '540') return 'MobileHome'
  if (
    /^(?:100|11[0-4]|300|400|50[0-5])$/.test(code) &&
    a.TOTBLDG === 0 &&
    !a.SFLA &&
    !a.YRBLT
  )
    return 'VacantLand'
  return 'LandParcel'
}
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    c = archive?.captures
  if (
    !Array.isArray(c) ||
    c.length !== 1 ||
    c[0]?.name !== 'parcel' ||
    !ctx.input.capture_documents?.parcel
  )
    return ctx.block('UNSUPPORTED_ARCHIVE')
  const req = c[0].request,
    id =
      archive.request_identifier ??
      /^PIN='(\d+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1]
  if (
    !pin(id) ||
    !matches(req, id) ||
    archive.sourceUrl !== href(req) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('PARCEL_REQUEST_MISMATCH')
  let d
  try {
    d = JSON.parse(await ctx.readCapture('parcel'))
  } catch {
    return ctx.reject('MALFORMED_CAPTURE')
  }
  if ([429, 502, 503, 504].includes(d?.error?.code))
    return ctx.retry('SERVICE_UNAVAILABLE')
  if (!exact(d, id)) return ctx.reject('INVALID_PARCEL')
  const { attributes: a, geometry } = d.features[0]
  const numeric = [
    'L_ADRNO',
    'YRBLT',
    'SFLA',
    'ACRES',
    'SF',
    'DEPTH',
    'FRONACT',
    'SALEDT',
    'P_VALASM3',
    'P_VALAPR3',
    'TOTLAND',
    'TOTBLDG',
    'TOTASDLAND',
    'TOTASDBLDG',
  ]
  if (
    fields.some(
      (k) =>
        a[k] != null &&
        (numeric.includes(k)
          ? !Number.isFinite(a[k])
          : typeof a[k] !== 'string'),
    )
  )
    return ctx.reject('INVALID_FIELD_TYPE')
  if (!a.L_ADRNO) return ctx.skip('NO_NUMBERED_SITE')
  const address = site(a)
  if (!Number.isSafeInteger(a.L_ADRNO) || a.L_ADRNO < 0 || !address)
    return ctx.reject('INVALID_SITUS')
  const rings = geometry?.rings
  if (
    d.geometryType !== 'esriGeometryPolygon' ||
    d.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length ||
    rings.some(
      (r) =>
        !Array.isArray(r) ||
        r.length < 4 ||
        r.some(
          (p) =>
            !Array.isArray(p) ||
            p.length !== 2 ||
            !p.every(Number.isFinite) ||
            p[0] < -93.7 ||
            p[0] > -92.85 ||
            p[1] < 36.95 ||
            p[1] > 37.5,
        ) ||
        r[0].join() !== r.at(-1).join(),
    )
  )
    return ctx.reject('INVALID_BOUNDARY')
  if (
    a.YRBLT &&
    (!Number.isSafeInteger(a.YRBLT) ||
      a.YRBLT < 1700 ||
      a.YRBLT > new Date().getUTCFullYear())
  )
    return ctx.reject('INVALID_BUILD_YEAR')
  const property = {
    parcel_identifier: id,
    property_type: propertyType(a),
    property_legal_description_text: a.LegalCombo?.trim() || null,
  }
  const subdiv = clean(a.SUBDIV)
  if (subdiv && !placeholder.test(subdiv)) property.subdivision = subdiv
  const usage = { R: 'Residential', A: 'Agricultural', C: 'Commercial' }[
    clean(a.CLASS)
  ]
  if (usage) property.property_usage_type = usage
  if (a.YRBLT > 0) property.property_structure_built_year = a.YRBLT
  const location = {
    section: clean(a.SECTION) || null,
    township: clean(a.TOWNSHIP) || null,
    range: clean(a.RANGE) || null,
    block: null,
  }
  // Appraised components and assessed components have distinct totals.
  // No assessment year or tax bill is present in the layer.
  const amounts = [
    a.TOTLAND,
    a.TOTBLDG,
    a.P_VALAPR3,
    a.TOTASDLAND,
    a.TOTASDBLDG,
    a.P_VALASM3,
  ]
  if (amounts.some((v) => v != null && (!Number.isSafeInteger(v) || v < 0)))
    return ctx.reject('INVALID_VALUATION')
  for (const [land, building, total] of [
    amounts.slice(0, 3),
    amounts.slice(3),
  ]) {
    if (
      total != null &&
      ((land ?? 0) + (building ?? 0) > total ||
        (land != null && building != null && land + building !== total))
    )
      return ctx.reject('CONFLICTING_VALUATION')
  }
  const tax = {
    tax_year: null,
    property_building_amount: a.TOTBLDG || null,
    monthly_tax_amount: null,
    period_end_date: null,
    period_start_date: null,
  }
  if (a.TOTLAND) tax.property_land_amount = a.TOTLAND
  if (a.P_VALAPR3) tax.property_market_value_amount = a.P_VALAPR3
  if (a.P_VALASM3) tax.property_assessed_value_amount = a.P_VALASM3
  const hasTax = Object.values(tax).some(Boolean)
  // SALEDT is the latest sale date at UTC midnight. There is no price.
  let sale
  if (a.SALEDT != null && a.SALEDT !== 0) {
    if (
      !Number.isSafeInteger(a.SALEDT) ||
      a.SALEDT % 86400000 ||
      a.SALEDT <= Date.UTC(1900, 0, 1) ||
      a.SALEDT > Date.now()
    )
      return ctx.reject('INVALID_SALE_DATE')
    sale = {
      ownership_transfer_date: new Date(a.SALEDT).toISOString().slice(0, 10),
    }
  }
  // The polygon schema has no interior ring semantics. Never fill a hole.
  for (const ring of rings) {
    let area = 0
    for (let i = 1; i < ring.length; i++) {
      const [x, y] = ring[i - 1],
        [u, v] = ring[i]
      area +=
        (x - ring[0][0]) * (v - ring[0][1]) -
        (u - ring[0][0]) * (y - ring[0][1])
    }
    if (!area) return ctx.reject('INVALID_BOUNDARY')
    if (area > 0) return ctx.block('UNSUPPORTED_INTERIOR_RING')
  }
  if (
    [a.ACRES, a.SF, a.DEPTH, a.FRONACT, a.SFLA].some((v) => v < 0) ||
    (a.SFLA && !Number.isSafeInteger(a.SFLA))
  )
    return ctx.reject('INVALID_AREA')
  const deed = {}
  if (sale) {
    for (const key of ['BOOK', 'PAGE']) {
      const v = a[key]
      if (
        v &&
        /^[A-Za-z0-9-]+$/.test(v) &&
        !/^([0-]+|NONE|UNKNOWN|NULL|NA)$/i.test(v)
      )
        deed[key.toLowerCase()] = v
    }
    const type = {
      WD: 'Warranty Deed',
      QCD: 'Quitclaim Deed',
      SWD: 'Special Warranty Deed',
    }[clean(a.SALES_INST)]
    if (type) deed.deed_type = type
  }
  const { begin, link, put, trace } = writer(ctx, req, 'parcel')
  await begin()
  trace('PIN', 'property', 'parcel_identifier')
  if (property.property_type !== 'LandParcel')
    trace('LUC', 'property', 'property_type')
  if (property.property_legal_description_text)
    trace('LegalCombo', 'property', 'property_legal_description_text')
  if (property.subdivision) trace('SUBDIV', 'property', 'subdivision')
  if (property.property_usage_type)
    trace('CLASS', 'property', 'property_usage_type')
  if (property.property_structure_built_year)
    trace('YRBLT', 'property', 'property_structure_built_year')
  await put('property', property)
  for (const [key, field] of Object.entries({
    L_ADRNO: 'street_number',
    L_ADRDIR: 'street_pre_directional_text',
    L_ADRSTR: 'street_name',
    L_ADRSUF: 'street_suffix_type',
    L_CITYNAME: 'city_name',
    L_ZIP1: 'postal_code',
    L_ZIP2: 'plus_four_postal_code',
  }))
    if (address[field]) trace(key, 'normalized_address', field)
  await link(
    'property_has_address',
    'property',
    await put('normalized_address', address),
  )
  if (Object.values(location).some(Boolean)) {
    for (const key of Object.keys(location))
      if (location[key]) trace(key.toUpperCase(), 'location', key)
    await link(
      'property_has_location',
      'property',
      await put('location', location),
    )
  }
  await link(
    'property_has_file',
    'property',
    await put('file', {
      name: 'Springfield GIS Greene County parcel ' + id + '.json',
      original_url: href(req),
    }),
  )
  if (hasTax) {
    for (const [key, field] of Object.entries({
      TOTLAND: 'property_land_amount',
      TOTBLDG: 'property_building_amount',
      P_VALAPR3: 'property_market_value_amount',
      P_VALASM3: 'property_assessed_value_amount',
    }))
      if (tax[field]) trace(key, 'tax', field)
    await link('property_has_tax', 'property', await put('tax', tax))
  }
  if (sale) {
    trace('SALEDT', 'sales_history', 'ownership_transfer_date')
    await link(
      'property_has_sales_history',
      'property',
      await put('sales_history', sale),
    )
  }
  if (deed.book && deed.page) {
    trace('BOOK', 'deed', 'book')
    trace('PAGE', 'deed', 'page')
    if (deed.deed_type) trace('SALES_INST', 'deed', 'deed_type')
    await link(
      'sales_history_has_deed',
      'sales_history',
      await put('deed', deed),
    )
  }
  trace('PIN', 'parcel', 'parcel_identifier')
  await link(
    'property_has_parcel',
    'property',
    await put('parcel', { parcel_identifier: id }),
  )
  for (const [i, ring] of rings.entries()) {
    const name = 'geometry_' + i
    const polygon = ring.map(([longitude, latitude]) => ({
      longitude,
      latitude,
    }))
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', i], {
      entity: name,
      field: 'polygon',
    })
    await link(
      'parcel_has_geometry',
      'parcel',
      await put('geometry', { polygon }, name),
    )
  }
  const feet = (v) => (v > 0 && Number.isSafeInteger(v) ? v : null)
  if (a.ACRES || feet(a.SF) || feet(a.FRONACT) || feet(a.DEPTH)) {
    const lot = {
      lot_size_acre: a.ACRES || null,
      lot_area_sqft: feet(a.SF),
      lot_type: a.ACRES
        ? a.ACRES > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre'
        : null,
      lot_length_feet: feet(a.FRONACT),
      lot_width_feet: feet(a.DEPTH),
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    }
    for (const [field, key] of Object.entries({
      lot_size_acre: 'ACRES',
      lot_type: 'ACRES',
      lot_area_sqft: 'SF',
      lot_length_feet: 'FRONACT',
      lot_width_feet: 'DEPTH',
    }))
      if (lot[field]) trace(key, 'lot', field)
    await link('property_has_lot', 'property', await put('lot', lot))
  }
  if (a.SFLA > 0) {
    // SFLA describes interior living space, not the whole building.
    const layout = {
      space_type: 'Living Area',
      space_type_index: '1',
      is_exterior: false,
      is_finished: true,
      livable_area_sq_ft: a.SFLA,
      flooring_material_type: null,
      size_square_feet: null,
      has_windows: null,
      window_design_type: null,
      window_material_type: null,
      window_treatment_type: null,
      furnished: null,
      paint_condition: null,
      flooring_wear: null,
      clutter_level: null,
      visible_damage: null,
      countertop_material: null,
      cabinet_style: null,
      fixture_finish_quality: null,
      design_style: null,
      natural_light_quality: null,
      decor_elements: null,
      pool_type: null,
      pool_equipment: null,
      spa_type: null,
      safety_features: null,
      view_type: null,
      lighting_features: null,
      condition_issues: null,
      pool_condition: null,
      pool_surface_type: null,
      pool_water_quality: null,
    }
    for (const field of [
      'space_type',
      'is_exterior',
      'is_finished',
      'livable_area_sq_ft',
    ])
      trace('SFLA', 'layout', field)
    await link('property_has_layout', 'property', await put('layout', layout))
  }
}
