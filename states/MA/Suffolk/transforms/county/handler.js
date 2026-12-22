// MassGIS (Bureau of Geographic Information), Commonwealth of Massachusetts EOTSS.
const url = 'https://services1.arcgis.com/hGdibHYSPO59RG1h/ArcGIS/rest/services/Massachusetts_Property_Tax_Parcels/FeatureServer/0/query'
const towns = [35, 57, 248, 346]
const fields = 'LOC_ID,TOWN_ID,PROP_ID,NO_MATCH,USE_CODE,SITE_ADDR,ADDR_NUM,FULL_STR,LOCATION,CITY,ZIP,YEAR_BUILT,UNITS,ZONING,STYLE,STORIES,LOT_SIZE,LOT_UNITS,FY,TOTAL_VAL,BLDG_VAL,LAND_VAL,LS_DATE,LS_BOOK,LS_PAGE'

function query(id) {
  // Use the State Plane coordinates in LOC_ID to bound the index scan.
  // Match the complete string independently, including the feet/meter prefix.
  if (typeof id !== 'string' || !/^(?:F_\d{6}_\d{7}|M_\d{6}_\d{6})$/.test(id)) return null
  const [unit, east, north] = id.split('_')
  const x = Number(east), y = Number(north)
  return {
    where: ["TOWN_ID IN (" + towns.join(',') + ") AND LOC_ID='" + id + "'"],
    geometry: [[x - 100, y - 100, x + 100, y + 100].join(',')],
    inSR: [unit === 'F' ? '2249' : '26986'], geometryType: ['esriGeometryEnvelope'],
    resultRecordCount: ['2'],
    outFields: [fields], returnGeometry: ['true'], outSR: ['4326'], f: ['json'],
  }
}

function matches(data, id) {
  // A stacked polygon can describe multiple separate assessments.
  const a = data?.features?.[0]?.attributes
  return !data?.error && !data?.exceededTransferLimit &&
    Array.isArray(data?.features) && data.features.length === 1 &&
    a?.LOC_ID === id && towns.includes(a.TOWN_ID) && a.NO_MATCH === 'N' &&
    typeof a.PROP_ID === 'string' && a.PROP_ID.trim().length > 0 &&
    !/^(?:N\/A|NONE|UNKNOWN|NULL|0+)$/i.test(a.PROP_ID.trim()) &&
    Object.keys(a).every(key => fields.split(',').includes(key))
}

const blank = keys => Object.fromEntries(keys.split(' ').map(k => [k, null]))

// Validate the returned situs locality without supplying a missing CITY.
const places = {
  35: 'BOSTON|EAST BOSTON|SOUTH BOSTON|ALLSTON|BRIGHTON|CHARLESTOWN|DORCHESTER|HYDE PARK|JAMAICA PLAIN|MATTAPAN|ROSLINDALE|ROXBURY|WEST ROXBURY',
  57: 'CHELSEA', 248: 'REVERE', 346: 'WINTHROP',
}
const clean = v => typeof v === 'string' ? v.trim().toUpperCase().replace(/\s+/g, ' ') : ''
const suffixes = {
  ST: 'St', STREET: 'St', AVE: 'Ave', AV: 'Ave', AVENUE: 'Ave', RD: 'Rd', ROAD: 'Rd',
  DR: 'Dr', DRIVE: 'Dr', CT: 'Ct', COURT: 'Ct', LN: 'Ln', LANE: 'Ln', WAY: 'Way',
  PL: 'Pl', PLACE: 'Pl', BLVD: 'Blvd', BOULEVARD: 'Blvd', CIR: 'Cir', CIRCLE: 'Cir',
  TER: 'Ter', TERR: 'Ter', TERRACE: 'Ter', HWY: 'Hwy', HIGHWAY: 'Hwy', SQ: 'Sq',
  SQUARE: 'Sq', PKWY: 'Pkwy', PARKWAY: 'Pkwy', TRL: 'Trl', TRAIL: 'Trl', PATH: 'Path',
}
const unknown = /\b(?:NOT AVAILABLE|UNKNOWN|UNNAMED|NO NAME|UNASSIGNED|NONE|NULL|N\/A|TBD|VACANT|PO BOX|MULTIPLE|VARIOUS|UNK)\b/

function situs(a, condo) {
  const city = clean(a.CITY), zip = clean(a.ZIP), number = clean(a.ADDR_NUM)
  const street = clean(a.FULL_STR), site = clean(a.SITE_ADDR)
  // Retain both numbers when the assessor supplies a compound ADDR_NUM.
  const base = number + ' ' + street
  if ([a.ZIP, a.LOCATION].some(v => v != null && typeof v !== 'string') ||
      !places[a.TOWN_ID].split('|').includes(city) ||
      (zip && !/^02\d{3}(?:-?\d{4})?$/.test(zip)) ||
      !/^[1-9]\d{0,5}(?:[A-Z]| 1\/2|[ -][1-9]\d{0,5})?$/.test(number) ||
      !street || unknown.test(site) || !(site === base || site.startsWith(base + ' '))) return null

  const units = new Set()
  for (const text of [site.slice(base.length).trim(), clean(a.LOCATION)]) {
    if (!text) continue
    const unit = /^(?:(?:UNIT|APT|STE|SUITE) +#? *|# *)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(text)?.[1] ||
      (condo && /^(?:[A-Z]|[A-Z]?\d+[A-Z]?)$/.test(text) ? text : null)
    if (!unit || unknown.test(unit) || /^(?:0+|NA|REAR|SIDE|UNIT|APT)$/.test(unit)) return null
    units.add(unit)
  }
  if (units.size > 1 || (condo && !units.size)) return null
  const words = street.replace(/\./g, '').split(' ')
  const dir = /^(?:[NS][EW]?|[EW])$/
  const post = words.length > 2 && dir.test(words.at(-1)) ? words.pop() : null
  const suffix = words.length > 1 && suffixes[words.at(-1)]
  if (suffix) words.pop()
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null
  const name = words.join(' ')
  if (!/^[A-Z0-9 '-]+$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:APT|UNIT|SUITE|STE|REAR|LOT|BLDG|FLOOR|UNITS|SIDE|BASEMENT|BUILDING|RM|FL)\b/.test(name) ||
      (words.length > 1 && words.some(w => dir.test(w))) || (!suffix && words.length > 1 &&
        (words.some(w => suffixes[w]) || /\d/.test(name)))) return null
  return {
    country_code: 'US', state_code: 'MA', county_name: 'Suffolk', city_name: city,
    postal_code: zip.slice(0, 5) || null, plus_four_postal_code: zip.slice(5).replace('-', '') || null,
    street_number: number, street_name: name, street_suffix_type: suffix || null,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: [...units][0] || null, route_number: null,
  }
}

function property(a, code) {
  const built = Number.isInteger(a.YEAR_BUILT) && a.YEAR_BUILT >= 1600 && a.YEAR_BUILT <= a.FY
  const land = /^13[012]$/.test(code)
  const building = built || (Number.isSafeInteger(a.BLDG_VAL) && a.BLDG_VAL > 0)
  if ((land && building) || (!land && !building && code !== '102')) return null
  const prop = {
    parcel_identifier: a.LOC_ID, property_legal_description_text: null,
    property_type: code === '102' ? 'Unit' : land ? 'LandParcel' : code === '103' ? 'ManufacturedHome' : 'Building',
  }
  if (code === '102') prop.ownership_estate_type = 'Condominium'
  if (/^1\d\d$/.test(code)) prop.property_usage_type = 'Residential'
  if (/^3\d\d$/.test(code)) prop.property_usage_type = 'Commercial'
  if (/^4\d\d$/.test(code)) prop.property_usage_type = 'Industrial'
  if (built) prop.property_structure_built_year = a.YEAR_BUILT
  if (Number.isInteger(a.UNITS) && a.UNITS > 0) prop.number_of_units = a.UNITS
  if (clean(a.ZONING) && !unknown.test(clean(a.ZONING))) prop.zoning = clean(a.ZONING)
  const style = clean(a.STYLE)
  if (['ROW END', 'ROW MIDDLE', 'TOWNHOUSE', 'TOWNHOME'].includes(style)) prop.structure_form = 'TownhouseRowhouse'
  if (style === 'SEMI-DET' && code === '101') prop.structure_form = 'SingleFamilySemiDetached'
  if (style === 'APT 4-6 UNITS') prop.structure_form = 'MultiFamilyLessThan10'
  if (style === 'DUPLEX') prop.structure_form = 'Duplex'
  if (style === 'TRIPLEX') prop.structure_form = 'Triplex'
  return prop
}

function originalUrl(filters) {
  return url + '?' + Object.entries(filters).map(([key, [value]]) => key + '=' +
    encodeURIComponent(value).replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29')).join('&')
}

export async function handler({input, readCapture, map, writeJson, writeRelationship, block, reject, skip}) {
  const archive = input?.captures
  if (!Array.isArray(archive?.captures)) return block('UNSUPPORTED_CAPTURE_FORMAT')
  if (archive.captures.length !== 1 || archive.captures[0]?.name !== 'assessment' ||
      archive.captures[0].path !== 'captures/assessment.json' ||
      archive.captures[0].type !== 'json' || !input.capture_documents?.assessment) return reject('EXPECTED_EMBEDDED_ASSESSMENT')
  const req = archive.captures[0].request
  const q = req?.multiValueQueryString
  const id = / LOC_ID='([^']+)'$/.exec(q?.where?.[0])?.[1]
  const expected = query(id)
  if (!expected || Object.keys(req).some(k => !['url', 'method', 'multiValueQueryString'].includes(k)) ||
      (archive.sourceUrl != null && (typeof archive.sourceUrl !== 'string' ||
        archive.sourceUrl.replace(/\+/g, '%20') !== originalUrl(expected))) ||
      req.url !== url || req.method !== 'GET' ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => JSON.stringify(q[k]) !== JSON.stringify(expected[k])) ||
      [archive.request_identifier, input.parcel?.parcel_identifier].some(v => v != null && v !== id))
    return reject('CONFLICTING_PARCEL_REQUEST')

  const raw = await readCapture('assessment')
  let data
  try { data = JSON.parse(raw) } catch { return reject('INVALID_ASSESSMENT_JSON') }
  if (!matches(data, id)) return reject('INVALID_ASSESSMENT_MATCH')
  const a = data.features[0].attributes
  if (fields.split(',').some(key => !Object.hasOwn(a, key))) return block('MISSING_ASSESSMENT_FIELDS')
  const code = /^(\d{3})/.exec(clean(a.USE_CODE))?.[1] || ''
  const address = situs(a, code === '102')
  if (!address) return reject('UNRESOLVED_SITUS')
  const prop = property(a, code)
  if (!prop) return reject('UNRESOLVED_PROPERTY_TYPE')

  // Required location fields are not encoded separately in the local assessment ID.
  const entities = {
    property: prop, normalized_address: address,
    location: {lot: null, block: null, section: null, township: null, range: null},
    file: {name: 'MassGIS ' + id + ' ' + a.PROP_ID + '.json', original_url: originalUrl(expected)},
  }
  const links = [
    ['property_has_address', 'property', 'normalized_address'],
    ['property_has_location', 'property', 'location'],
    ['property_has_file', 'property', 'file'],
  ]

  // No parcel-level allocation is supplied for consideration.
  const d = a.LS_DATE
  const absent = d == null || ['', '00000000'].includes(d)
  if (!absent) {
    if (typeof d !== 'string' || !/^(18|19|20)\d{6}$/.test(d) ||
        (Number.isInteger(a.FY) && Number(d.slice(0, 4)) > a.FY))
      return reject('INVALID_SALE_DATE')
    const iso = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6)
    const parsed = new Date(iso)
    if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== iso)
      return reject('INVALID_SALE_DATE')
    entities.sales_history = {ownership_transfer_date: iso}
    links.push(['property_has_sales_history', 'property', 'sales_history'])
  }

  const values = [a.TOTAL_VAL, a.BLDG_VAL, a.LAND_VAL]
  if (values.some(v => v != null)) {
    if (!Number.isInteger(a.FY) || a.FY < 1900 || a.FY > 2100 ||
        values.some(v => v != null && (!Number.isSafeInteger(v) || v < 0)))
      return reject('INVALID_ASSESSMENT_VALUES')
    // Other improvements can also contribute to the reported total.
    entities.tax = {
      tax_year: a.FY, property_assessed_value_amount: a.TOTAL_VAL ?? null,
      property_building_amount: a.BLDG_VAL ?? null, property_land_amount: a.LAND_VAL ?? null,
      monthly_tax_amount: null, period_start_date: null, period_end_date: null,
    }
    links.push(['property_has_tax', 'property', 'tax'])
  }

  entities.parcel = {parcel_identifier: id}
  links.push(['property_has_parcel', 'property', 'parcel'])
  // The geometry schema can represent one exterior ring without holes.
  const rings = data.features[0].geometry?.rings
  if (Array.isArray(rings) && rings.length === 1) {
    const ring = rings[0]
    if (data.spatialReference?.wkid !== 4326 || !Array.isArray(ring) || ring.length < 4 ||
        ring.some(p => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite) ||
          p[0] < -71.25 || p[0] > -70.8 || p[1] < 42.2 || p[1] > 42.5) ||
        String(ring[0]) !== String(ring.at(-1)) || new Set(ring.map(String)).size < 3)
      return reject('INVALID_BOUNDARY')
    entities.geometry = {polygon: ring.map(([longitude, latitude]) => ({longitude, latitude}))}
    links.push(['parcel_has_geometry', 'parcel', 'geometry'])
  }
  if (code !== '102' && Number.isFinite(a.LOT_SIZE) && a.LOT_SIZE > 0 &&
      (a.LOT_UNITS === 'Acres' || (a.LOT_UNITS === 'Square Feet' && Number.isInteger(a.LOT_SIZE)))) {
    entities.lot = blank('lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues')
    if (a.LOT_UNITS === 'Acres') entities.lot.lot_size_acre = a.LOT_SIZE
    else entities.lot.lot_area_sqft = a.LOT_SIZE
    links.push(['property_has_lot', 'property', 'lot'])
  }
  const style = ['Colonial', 'Contemporary', 'Victorian', 'Ranch', 'Craftsman', 'Tudor', 'Farmhouse']
    .find(s => s.toUpperCase() === clean(a.STYLE))
  const stories = /^\d+(?:\.\d+)?$/.test(clean(a.STORIES)) ? Number(a.STORIES) : null
  const form = clean(a.STYLE)
  const attachment = form === 'ROW MIDDLE' ? 'Attached' :
    ['SEMI-DET', 'ROW END'].includes(form) ? 'SemiDetached' : form === 'DETACHED' ? 'Detached' : null
  if (style || attachment || stories > 0) {
    entities.structure = blank('architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators')
    if (attachment) entities.structure.attachment_type = attachment
    if (style) entities.structure.architectural_style_type = style
    if (stories > 0) entities.structure.number_of_stories = stories
    links.push(['property_has_structure', 'property', 'structure'])
  }
  // Withhold suspect paired all-nines references.
  if (entities.sales_history && !(/^9{5,}$/.test(a.LS_BOOK) && /^9{3,}$/.test(a.LS_PAGE)) &&
      [a.LS_BOOK, a.LS_PAGE].every(v =>
      typeof v === 'string' && /^\d+$/.test(v) && !/^0+$/.test(v))) {
    entities.deed = {book: a.LS_BOOK, page: a.LS_PAGE}
    links.push(['sales_history_has_deed', 'sales_history', 'deed'])
  }

  // Trace non-null facts to their original attribute paths in the embedded feature.
  function trace(entity, fields) {
    for (const [field, key] of Object.entries(fields)) {
      if (entities[entity]?.[field] != null && a[key] != null)
        map('assessment', ['features', 0, 'attributes', key], {entity, field})
    }
  }
  trace('property', {
    parcel_identifier: 'LOC_ID', property_structure_built_year: 'YEAR_BUILT',
    number_of_units: 'UNITS', zoning: 'ZONING', structure_form: 'STYLE',
    property_usage_type: 'USE_CODE', ownership_estate_type: 'USE_CODE',
    property_type: prop.property_type !== 'Building' ? 'USE_CODE' :
      prop.property_structure_built_year ? 'YEAR_BUILT' : 'BLDG_VAL',
  })
  trace('normalized_address', {
    city_name: 'CITY', county_name: 'TOWN_ID', street_number: 'ADDR_NUM',
    street_name: 'FULL_STR', street_suffix_type: 'FULL_STR', street_pre_directional_text: 'FULL_STR',
    street_post_directional_text: 'FULL_STR', postal_code: 'ZIP', plus_four_postal_code: 'ZIP',
    unit_identifier: clean(a.LOCATION) ? 'LOCATION' : 'SITE_ADDR',
  })
  trace('file', {name: 'PROP_ID'})
  trace('parcel', {parcel_identifier: 'LOC_ID'})
  trace('tax', {tax_year: 'FY', property_assessed_value_amount: 'TOTAL_VAL',
    property_land_amount: 'LAND_VAL', property_building_amount: 'BLDG_VAL'})
  trace('sales_history', {ownership_transfer_date: 'LS_DATE'})
  trace('deed', {book: 'LS_BOOK', page: 'LS_PAGE'})
  trace('lot', {lot_size_acre: 'LOT_SIZE', lot_area_sqft: 'LOT_SIZE'})
  trace('structure', {architectural_style_type: 'STYLE', attachment_type: 'STYLE', number_of_stories: 'STORIES'})

  // All evidence decisions precede the first write.
  async function link(type, from, to) {
    await writeRelationship({type, name: 'rel_' + from + '_' + to, from, to})
  }
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.assessment)
  for (const [key, value] of Object.entries(entities)) {
    await writeJson(key, value)
    await link(key + '_has_source_http_request', key, 'source_http_request')
  }
  for (const args of links) await link(...args)
}
