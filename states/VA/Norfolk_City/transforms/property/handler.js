const dataset = 'parcel'
const views = {
  sites: 'ere7-kake',
  fy19: 'th3n-jr9u',
  fy20: 'pdf2-gh9c',
  fy21: '8bfx-a5g8',
  fy22: '7tu9-2ytx',
  fy23: 'yvpm-8aid',
  fy24: '9gmp-9x4c',
  fy25: 'g7sg-tivf',
  fy26: 'm5ya-5grb',
  fy27: 'qva7-tzrf',
}
// Norfolk Open Data. The FY20 and FY27 columns are numeric in Socrata.
// Keep the exact string in the request. Never coerce the account to a number.
const valid = (id) => typeof id === 'string' && /^\d{8}$/.test(id) && id !== '00000000'
function projection(n) {
  if (n === 'sites')
    return 'tax_account_number,gpin,full_address,address_status,house_number,predirectional,pretype,street_name,street_type,suffix_direction,parcel_centroid_latitude,parcel_centroid_longitude'
  const history =
    'parcel_id,lrsn,gpin,extension,effective_year,current_land_value,current_improvement_value,current_total_value,transfer_date,document_number'
  return n === 'fy27'
    ? history +
        ',legal_description,property_street_number,property_street_number_suffix,property_street_direction,property_street_name,property_street_type,property_street_suffix,unit_number,property_city,property_zip,acreage,land_square_footage,property_class_description,property_use,residential_finished_living,commercial_building_area,improvement_year_built'
    : history
}
const accountField = (n) => (n === 'sites' ? 'tax_account_number' : 'parcel_id')
function request(n, id) {
  return {
    method: 'GET',
    url: 'https://data.norfolk.gov/resource/' + views[n] + '.json',
    multiValueQueryString: { [accountField(n)]: [id], $select: [projection(n)], $limit: ['100'] },
  }
}
function validRows(n, id, rows) {
  if (
    !valid(id) ||
    !Array.isArray(rows) ||
    rows.length >= 100 ||
    (n === 'sites' && rows.length !== 1) ||
    (n === 'fy27' && !rows.length)
  )
    return false
  const expected = ['fy20', 'fy27'].includes(n) ? id.replace(/^0+/, '') : id
  const fields = projection(n).split(',')
  return rows.every(
    (r) =>
      r?.[accountField(n)] === expected &&
      Object.entries(r).every(([k, v]) => fields.includes(k) && typeof v === 'string') &&
      /^\d+$/.test(r.gpin || '') &&
      (n === 'sites' || /^\d+$/.test(r.lrsn || '')),
  )
}
function same(actual, expected) {
  const q = actual?.multiValueQueryString,
    e = expected.multiValueQueryString
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    Object.keys(actual).sort().join() === 'method,multiValueQueryString,url' &&
    q &&
    Object.keys(q).length === Object.keys(e).length &&
    Object.keys(e).every((k) => JSON.stringify(q[k]) === JSON.stringify(e[k]))
  )
}
class Invalid extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
function check(ok, code) {
  if (!ok) throw new Invalid(code)
}
const selected = (dataset) => (dataset === 'parcel' ? ['sites', 'fy27'] : Object.keys(views))
function verify(data) {
  const site = data.sites[0],
    p = data.fy27[0]
  for (const [name, rows] of Object.entries(data)) {
    if (name === 'sites') continue
    const extensions = new Set()
    for (const r of rows) {
      check(
        !/^0+$/.test(r.gpin) && !/^0+$/.test(r.lrsn) && r.gpin === site.gpin && r.lrsn === p.lrsn,
        'PARCEL_CONFLICT',
      )
      check(
        rows.length === 1 || (r.extension?.trim() && !extensions.has(r.extension.trim())),
        'AMBIGUOUS_BUILDING',
      )
      extensions.add(r.extension?.trim())
    }
  }
}
const clean = (v) => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const direction = /^(?:[NS][EW]?|[EW])$/
function address(number, pre, street, type, post, unit, city, zip, plus) {
  const long = {
    AV: 'Ave',
    AVENUE: 'Ave',
    STREET: 'St',
    ROAD: 'Rd',
    COURT: 'Ct',
    BOULEVARD: 'Blvd',
    LANE: 'Ln',
    DRIVE: 'Dr',
    PLACE: 'Pl',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    TERRACE: 'Ter',
    SQUARE: 'Sq',
    HIGHWAY: 'Hwy',
    CRESCENT: 'Cres',
    TRAIL: 'Trl',
    POINT: 'Pt',
    COVE: 'Cv',
    CROSSING: 'Xing',
    WALK: 'Walk',
    EXTENSION: 'Ext',
  }
  const suffix = Object.hasOwn(long, type)
    ? long[type]
    : type.slice(0, 1) + type.slice(1).toLowerCase()
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^99999/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(N|S|W|E|NW|NE|SW|SE|UNADDRESSED|UNKNOWN|UNASSIGNED|UNNAMED|NOT ASSIGNED|TBD|NONE|NULL|NO NAME|TEMPORARY|PENDING|UNAVAILABLE|PO BOX|P O BOX|APT|UNIT|LOT|STE|SUITE|BLDG|BLOCK|AND)\b/.test(
      street,
    ) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    !/^(Ave|St|Rd|Ct|Blvd|Ln|Dr|Pl|Cir|Pkwy|Ter|Sq|Hwy|Cres|Trl|Pt|Cv|Xing|Walk|Way|Loop|Run|Park|Mews|Row|Plz|Path|Cmn|Lndg|Ext)$/.test(
      suffix,
    ) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(NONE|NULL|UNKNOWN|TBD|0+)$/.test(unit)))
  )
    return null
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: suffix,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus || null,
    state_code: 'VA',
    country_code: 'US',
    county_name: 'Norfolk city',
  }
}
function read(ctx, archive) {
  const id = ctx.input.parcel?.parcel_identifier,
    a = archive.assembly
  check(
    valid(id) &&
      a?.dataset === dataset &&
      a.assembler === 'by_account' &&
      archive.request_identifier === a.record_key &&
      (dataset === 'events' || a.record_key === id) &&
      Array.isArray(a.sources) &&
      a.sources.length === names.length,
    'INVALID_ASSEMBLY',
  )
  const data = {}
  for (const c of archive.captures) {
    const n = c.name,
      s = a.sources.find((x) => x?.source_id === n),
      p = c.provenance,
      q = request(n, id)
    check(
      s &&
        typeof s.key === 'string' &&
        s.key.trim() &&
        p?.kind === 'capture' &&
        p.input_key === s.key &&
        p.source_id === n &&
        p.original_name === n &&
        p.original_path === c.path &&
        c.path === 'captures/' + n + '.json' &&
        c.type === 'json' &&
        /^[a-f0-9]{64}$/.test(s.sha256) &&
        p.input_sha256 === s.sha256 &&
        same(p.original_request, q) &&
        same(c.request, q),
      'INVALID_PROVENANCE',
    )
    const raw = ctx.readCaptureBytes(n).toString()
    let rows
    try {
      rows = JSON.parse(raw)
    } catch {
      throw new Invalid('INVALID_JSON')
    }
    if ([429, 502, 503, 504].includes(rows?.error?.code)) throw temporary
    check(validRows(n, id, rows), 'INVALID_ACCOUNT_ROWS')
    data[n] = rows
  }
  verify(data)
  return data
}
function number(v) {
  check(
    typeof v === 'string' &&
      /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v) &&
      Number(v) <= Number.MAX_SAFE_INTEGER,
    'INVALID_AMOUNT',
  )
  return Number(v)
}
function facts(data) {
  const s = data.sites[0],
    rows = data.fy27,
    p = rows[0]
  for (const row of rows) {
    for (const k of projection('fy27').split(',')) {
      if (
        ![
          'extension',
          'residential_finished_living',
          'commercial_building_area',
          'improvement_year_built',
          'transfer_date',
          'document_number',
          'current_land_value',
          'current_total_value',
          'current_improvement_value',
          'effective_year',
        ].includes(k)
      )
        check(row[k] === p[k], 'AMBIGUOUS_PROPERTY')
    }
  }
  const [num, pre, street, type, post, unit, city] = [
    p.property_street_number,
    p.property_street_direction,
    p.property_street_name,
    p.property_street_type,
    p.property_street_suffix,
    p.unit_number,
    p.property_city,
  ].map(clean)
  const zip = /^(235\d\d)(?:-(\d{4}))?$/.exec(clean(p.property_zip))
  check(!clean(p.property_street_number_suffix) && city === 'NORFOLK' && zip, 'INVALID_SITUS')
  const site = address(num, pre, street, type, post, unit, city, zip[1], zip[2])
  const fields = [
    s.house_number,
    s.predirectional,
    s.street_name,
    s.street_type,
    s.suffix_direction,
  ].map(clean)
  const GIS = address(...fields, unit, city, zip[1], zip[2])
  check(
    site &&
      s.address_status === 'A' &&
      !clean(s.pretype) &&
      fields.filter(Boolean).join(' ') === clean(s.full_address) &&
      JSON.stringify(GIS) === JSON.stringify(site),
    'ADDRESS_CONFLICT',
  )
  check(
    [s.parcel_centroid_latitude, s.parcel_centroid_longitude].every((v) =>
      /^-?\d+(?:\.\d+)?$/.test(v),
    ),
    'INVALID_CENTROID',
  )
  const latitude = Number(s.parcel_centroid_latitude),
    longitude = Number(s.parcel_centroid_longitude)
  check(
    latitude > 36.78 && latitude < 37.02 && longitude > -76.4 && longitude < -76.1,
    'INVALID_CENTROID',
  )
  const location = {
    latitude,
    longitude,
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
  }
  const use = clean(p.property_use),
    condo = /\bCONDO(?:MINIUM)?\b/.test(use)
  const legalUnit = /^UNIT ([A-Z0-9-]+)\b/.exec(clean(p.legal_description))
  check((!condo || unit) && (!legalUnit || unit === legalUnit[1]), 'CONDO_UNIT_CONFLICT')
  const property = {
    parcel_identifier: s.tax_account_number,
    property_type: condo ? 'Unit' : 'LandParcel',
    property_legal_description_text: p.legal_description?.trim() || null,
  }
  if (condo) property.ownership_estate_type = 'Condominium'
  if (use === 'SINGLE FAMILY - DETACHED') property.structure_form = 'SingleFamilyDetached'
  if (condo || use === 'SINGLE FAMILY - DETACHED' || use === 'RESIDENTIAL')
    property.property_usage_type = 'Residential'
  if (use === 'COMMERCIAL') property.property_usage_type = 'Commercial'
  if (rows.length === 1 && p.improvement_year_built && p.improvement_year_built !== '0') {
    check(
      /^\d{4}$/.test(p.improvement_year_built) &&
        +p.improvement_year_built >= 1600 &&
        +p.improvement_year_built <= new Date().getUTCFullYear() + 1,
      'INVALID_BUILD_YEAR',
    )
    property.property_structure_built_year = +p.improvement_year_built
  }
  return { site, property, location }
}
function select(ctx, data) {
  const p = data.fy27[0]
  const acres = p.acreage ? number(p.acreage) : 0,
    sqft = p.land_square_footage ? number(p.land_square_footage) : 0
  check(Number.isSafeInteger(sqft), 'INVALID_LOT_AREA')
  const layouts = []
  for (const [i, r] of data.fy27.entries()) {
    for (const [field, type] of [
      ['residential_finished_living', 'Living Area'],
      ['commercial_building_area', 'Building'],
    ]) {
      if (!r[field] || r[field] === '0') continue
      const area = number(r[field])
      check(area > 0, 'INVALID_LAYOUT_AREA')
      layouts.push({ i, field, type, area })
    }
  }
  layouts.sort((a, b) =>
    (data.fy27[a.i].extension || '').localeCompare(data.fy27[b.i].extension || ''),
  )
  return { acres, sqft, layouts }
}
async function publish({ emit, link, trace }, r) {
  trace('sites', 0, 'tax_account_number', 'parcel', 'parcel_identifier')
  await emit('parcel', { parcel_identifier: r.property.parcel_identifier }, 'sites')
  await link('property_has_parcel', 'property', 'parcel')
  for (const k of ['latitude', 'longitude'])
    trace('sites', 0, 'parcel_centroid_' + k, 'geometry', k)
  await emit(
    'geometry',
    { latitude: r.location.latitude, longitude: r.location.longitude },
    'sites',
  )
  await link('parcel_has_geometry', 'parcel', 'geometry')
  if (r.acres || r.sqft) {
    const lot = {
      lot_type: (r.acres ? r.acres > 0.25 : r.sqft > 10890)
        ? 'GreaterThanOneQuarterAcre'
        : 'LessThanOrEqualToOneQuarterAcre',
      lot_area_sqft: r.sqft || null,
      lot_width_feet: null,
      lot_length_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    }
    if (r.acres) {
      lot.lot_size_acre = r.acres
      trace('fy27', 0, 'acreage', 'lot', 'lot_size_acre')
    }
    if (r.sqft) trace('fy27', 0, 'land_square_footage', 'lot', 'lot_area_sqft')
    trace('fy27', 0, r.acres ? 'acreage' : 'land_square_footage', 'lot', 'lot_type')
    await emit('lot', lot, 'fy27')
    await link('property_has_lot', 'property', 'lot')
  }
  for (const [j, { i, field, type, area }] of r.layouts.entries()) {
    const key = 'layout_' + (j + 1)
    const layout = Object.fromEntries(
      'flooring_material_type has_windows window_design_type window_material_type window_treatment_type is_finished furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues is_exterior pool_condition pool_surface_type pool_water_quality'
        .split(' ')
        .map((k) => [k, null]),
    )
    Object.assign(layout, {
      is_exterior: false,
      space_type: type,
      space_type_index: String(j + 1),
      size_square_feet: area,
    })
    if (type === 'Living Area') layout.is_finished = true
    trace('fy27', i, field, key, 'size_square_feet')
    await emit('layout', layout, 'fy27', key)
    await link('property_has_layout', 'property', key)
  }
}
const names = selected(dataset),
  temporary = {}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, [v]]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&')
  )
}
export async function handler(ctx) {
  const archive = ctx.input.captures
  if (
    !Array.isArray(archive?.captures) ||
    archive.captures.length !== names.length ||
    !names.every((n) => archive.captures.some((c) => c?.name === n))
  )
    return ctx.reject('INVALID_CAPTURE_SET')
  if (names.some((n) => !ctx.input.capture_documents?.[n]))
    return ctx.block('EMBED_CAPTURES_REQUIRED')
  let r
  try {
    const data = read(ctx, archive)
    r = { ...facts(data), ...select(ctx, data) }
  } catch (e) {
    if (e === temporary) return ctx.retry('OPEN_DATA_UNAVAILABLE')
    if (e instanceof Invalid) return ctx.reject(e.code)
    throw e
  }
  if ('outcome' in r) return r.outcome
  const trace = (n, i, k, entity, field) => ctx.map(n, [i, k], { entity, field })
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  const req = (n) => 'source_http_request_' + n
  async function emit(type, value, n, key = type) {
    await ctx.writeJson(key, value)
    await link(type + '_has_source_http_request', key, req(n))
  }
  trace('sites', 0, 'tax_account_number', 'property', 'parcel_identifier')
  for (const [k, field] of Object.entries({
    legal_description: 'property_legal_description_text',
    improvement_year_built: 'property_structure_built_year',
    property_use: 'property_usage_type',
  }))
    if (r.property[field]) trace('fy27', 0, k, 'property', field)
  for (const field of ['structure_form', 'ownership_estate_type'])
    if (r.property[field]) trace('fy27', 0, 'property_use', 'property', field)
  for (const [k, field] of Object.entries({
    property_street_number: 'street_number',
    property_street_name: 'street_name',
    property_street_type: 'street_suffix_type',
    property_street_direction: 'street_pre_directional_text',
    property_street_suffix: 'street_post_directional_text',
    unit_number: 'unit_identifier',
    property_city: 'city_name',
    property_zip: 'postal_code',
  }))
    if (r.site[field]) trace('fy27', 0, k, 'normalized_address', field)
  if (r.site.plus_four_postal_code)
    trace('fy27', 0, 'property_zip', 'normalized_address', 'plus_four_postal_code')
  for (const k of ['latitude', 'longitude'])
    trace('sites', 0, 'parcel_centroid_' + k, 'location', k)
  for (const c of archive.captures) {
    await ctx.writeJson(req(c.name), c.request)
    await link(
      'source_http_request_has_source_document',
      req(c.name),
      ctx.input.capture_documents[c.name],
    )
  }
  await emit('property', r.property, 'fy27')
  await link('property_has_source_http_request', 'property', req('sites'))
  await emit('normalized_address', r.site, 'fy27')
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', r.location, 'sites')
  await link('property_has_location', 'property', 'location')
  for (const n of names) {
    await emit(
      'file',
      {
        name:
          'Norfolk Open Data ' +
          (n === 'sites'
            ? 'Address Information'
            : 'Property Assessment and Sales ' + n.toUpperCase()),
        original_url: href(request(n, r.property.parcel_identifier)),
        file_format: null,
      },
      n,
      'file_' + n,
    )
    await link('property_has_file', 'property', 'file_' + n)
  }
  await publish({ emit, link, trace }, r)
}
