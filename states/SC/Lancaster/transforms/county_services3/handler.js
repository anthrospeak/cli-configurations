const url =
  'https://services3.arcgis.com/rJcpRneDUBgTeCT3/ArcGIS/rest/services/SDE_County_Parcels_Patriot_View/FeatureServer/0/query'

const validId = (id) =>
  typeof id === 'string' &&
  /^(?!0000-)\d{4}[A-Z]?-[A-Z0-9]{2}-\d{3}\.\d{2}$/.test(id)
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    throw invalidSourceRecord;
  const feature = data.features[0],
    p = feature.attributes
  if (p.PIN !== id || p.ParcelID !== id)
    throw invalidSourceRecord;
  const restricted = /\b(?:CONFIDENTIAL(?:ITY)?|PROTECTED|REDACTED|RESTRICTED|SUPPRESS(?:ED|ION)?|WITHHELD|MASKED|UNDISCLOSED|EXEMPT|DO NOT (?:DISPLAY|PUBLISH|RELEASE)|PRIVATE|PRIVACY|SEALED|HIDDEN|XXX+)\b|\*{3,}/i
  if (Object.values(p).some((value) => typeof value === 'string' && restricted.test(value)))
    throw invalidSourceRecord
  return feature
}
const norm = (s) =>
  String(s ?? '')
    .trim()
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  LN: 'Ln',
  LANE: 'Ln',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  ST: 'St',
  STREET: 'St',
  TRL: 'Trl',
  TRAIL: 'Trl',
  PL: 'Pl',
  PLACE: 'Pl',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  TER: 'Ter',
  RUN: 'Run',
  LOOP: 'Loop',
  XING: 'Xing',
}
function siteAddress(raw) {
  const line = norm(raw)
  const unit = line.match(/,? (?:APT|UNIT|STE|SUITE|#) *([A-Z0-9-]+)$/)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const street_post_directional_text = dir(parts.at(-1))
  if (street_post_directional_text) parts.pop()
  const street_suffix_type = suffix[parts.pop()]
  const street_pre_directional_text = parts.length > 1 ? dir(parts[0]) : null
  if (street_pre_directional_text) parts.shift()
  const street_name = parts.join(' ')
  if (
    parts
      .slice(0, -1)
      .some((word, i) => suffix[word] && /^\d/.test(parts[i + 1]))
  )
    throw Error('Multiple numbered streets')
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(street_number) ||
    !street_suffix_type ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    /\b(?:NA|UNKNOWN|UNK|TBD|NOT ASSIGNED|NO SITUS|VARIOUS|AND|OR|STE|SUITE|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:0+|NA|UNKNOWN|NONE|NULL|TBD)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Lancaster',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_pre_directional_text,
    street_post_directional_text,
    street_suffix_type,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const where = req?.multiValueQueryString?.where
  const id = /^PIN='([^']+)'$/.exec(where?.[0])?.[1]
  if (
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    where?.length !== 1 ||
    !validId(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (k) => k != null && k !== id,
    )
  )
    throw invalidSourceRecord;
  const {
    attributes: p,
    geometry,
    centroid,
  } = parcel(JSON.parse(await readCapture('parcel')), id)

  if (norm(p.AltStreetNum) && norm(p.AltStreetNum) !== norm(p.StreetNum))
    throw Error('Conflicting street numbers')
  const address = siteAddress(norm(p.StreetNum) + ' ' + norm(p.StreetName))
  const unit = norm(p.CondoUnit).replace(/^(?:UNIT |#) */, '')
  if (unit) {
    if (
      !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      /^(?:0+|NA|TBD|UNKNOWN|NULL|NONE|UNASSIGNED|UNK)$/.test(unit) ||
      (address.unit_identifier && address.unit_identifier !== unit)
    )
      throw invalidSourceRecord;
    address.unit_identifier = unit
  }
  let seq = 0
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + ++seq, type, from, to })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await emit('normalized_address', address)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }

  if (norm(p.Zone1) && !['NA', 'NONE', 'UNKNOWN'].includes(norm(p.Zone1)))
    property.zoning = norm(p.Zone1)
  if (p.LegalDescription?.trim())
    property.property_legal_description_text = p.LegalDescription.trim()
  if (norm(p.BuildType) === 'TOWNHOUSE')
    property.structure_form = 'TownhouseRowhouse'
  if (['SING FAM DW', 'TOWNHOUSE'].includes(norm(p.BuildType)))
    property.property_usage_type = 'Residential'
  if (
    /^\d{4}$/.test(p.YearBuilt) &&
    +p.YearBuilt > 1600 &&
    +p.YearBuilt < 3000
  ) {
    property.property_structure_built_year = +p.YearBuilt
    if (+p.FinArea > 0 || norm(p.BuildType)) property.build_status = 'Improved'
  }
  if (
    /^\d{4}$/.test(p.EffYearBuilt) &&
    +p.EffYearBuilt > 1600 &&
    +p.EffYearBuilt < 3000
  )
    property.property_effective_built_year = +p.EffYearBuilt
  await emit('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  if (
    centroid &&
    !(
      centroid.x > -81.2 &&
      centroid.x < -80 &&
      centroid.y > 34 &&
      centroid.y < 35.2
    )
  )
    throw Error('Invalid parcel centroid')
  await emit('location', {
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
    latitude: centroid?.y ?? null,
    longitude: centroid?.x ?? null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = geometry?.rings
  if (rings?.length === 1) {
    const ring = rings[0]
    if (
      ring.length < 4 ||
      ring.some(([x, y]) => !(x > -81.2 && x < -80 && y > 34 && y < 35.2)) ||
      ring[0][0] !== ring.at(-1)[0] ||
      ring[0][1] !== ring.at(-1)[1]
    )
      throw invalidSourceRecord;
    await emit('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  // Reject a gross acreage discrepancy with this feature's own Web Mercator area.
  const estimate =
    (p.Shape__Area * Math.cos((centroid?.y * Math.PI) / 180) ** 2) /
    4046.8564224
  const reported = Number(p.TotalAcres)
  const acres =
    reported > estimate / 2 && reported < estimate * 2 ? reported : null
  if (Number.isFinite(acres) && acres > 0) {
    await emit('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type:
        acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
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
    })
    await link('property_has_lot', 'property', 'lot')
  }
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
  }
  structure.primary_framing_material =
    { WOOD: 'Wood Frame', STEEL: 'Steel Frame', MASONRY: 'Masonry' }[
      norm(p.Frame)
    ] || null
  structure.exterior_wall_material_primary =
    [
      'Wood Siding',
      'Brick',
      'Vinyl Siding',
      'Stucco',
      'Concrete Block',
      'Fiber Cement Siding',
      'Metal Siding',
    ].find((k) => norm(k) === norm(p.ExtWall)) || null
  if (+p.StoryHeight > 0) structure.number_of_stories = +p.StoryHeight
  if (+p.NumofBuilding > 0) structure.number_of_buildings = +p.NumofBuilding
  if (Object.values(structure).some(Boolean)) {
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  const layout = {
    space_type: null,
    space_type_index: null,
    flooring_material_type: null,
    size_square_feet: null,
    has_windows: null,
    window_design_type: null,
    window_material_type: null,
    window_treatment_type: null,
    is_finished: null,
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
    is_exterior: null,
    pool_condition: null,
    pool_surface_type: null,
    pool_water_quality: null,
  }
  // The assessor gives finished area, without a floor split or evidence of HVAC coverage.
  if (
    property.property_usage_type === 'Residential' &&
    /^[1-9]\d*$/.test(p.FinArea)
  ) {
    await emit(
      'layout',
      {
        ...layout,
        space_type: 'Living Area',
        space_type_index: '1',
        size_square_feet: +p.FinArea,
        is_finished: true,
        is_exterior: false,
      },
      'layout_living',
    )
    await link('property_has_layout', 'property', 'layout_living')
  }
  // Counts of completed interior rooms do not establish the finish status of the entire building.
  for (const [field, type] of [
    ['Bedrooms', 'Bedroom'],
    ['Kitchens', 'Kitchen'],
    ['FullBaths', 'Full Bathroom'],
    ['HalBbaths', 'Half Bathroom / Powder Room'],
  ]) {
    if (!norm(p[field])) continue
    if (!/^\d{1,2}$/.test(norm(p[field]))) throw Error('Ambiguous room count')
    for (let i = 1; i <= +p[field]; i++) {
      const key = 'layout_' + field.toLowerCase() + '_' + i
      await emit(
        'layout',
        {
          ...layout,
          space_type: type,
          space_type_index: String(i),
          is_exterior: false,
          is_finished: true,
        },
        key,
      )
      await link('property_has_layout', 'property', key)
    }
  }
  const sale = Number(p.SalePrice)
  const recorded =
    sale > 0 &&
    Number.isFinite(sale) &&
    !/(?:MULTI|BULK|PACKAGE|GROUP SALE|NO MATCH|COMBINED|\d+ PARCELS)/.test(
      norm([p.NAL, p.LegalDescription, p.Owner2, p.Owner3].join(' ')),
    )
  if (recorded) {
    await emit('sales_history', {
      ownership_transfer_date: null,
      purchase_price_amount: sale,
    })
    await link('property_has_sales_history', 'property', 'sales_history')
  }
  const seen = new Map()
  for (const role of recorded
    ? ['Owner1', 'Owner2', 'Owner3', 'Grantor']
    : ['Owner1', 'Owner2', 'Owner3']) {
    const raw = norm(p[role])
      .replace(/,$/, '')
      .replace(/ ET ?AL$/, '')
    if (
      !raw ||
      /\b(?:TRUST|TRUSTEE|HEIRS|UNKNOWN|ESTATE|C\/O|NONE|UNASSIGNED|VACANT)\b/.test(
        raw,
      )
    )
      continue
    const company = /\b(?:LLC|INC|LP|CORP|LTD|COMPANY)$/.test(raw)
    const type = company ? 'company' : 'person'
    const name = company ? raw : raw.split(' & ')[0].replace(/ &$/, '')
    const person =
      /^([A-Z][A-Z'-]+) ([A-Z][A-Z'-]+)(?: ([A-Z]+?))?(?: (JR|SR|II|III|IV))?$/.exec(
        name,
      )
    if (
      !company &&
      (!person ||
        /\b(?:BANK|INC|ENTERPRISES|ASSOCIATION|LLC|CHURCH|AGENCY|COMPANY|COUNTY|STATE|CITY|BUILDERS|PROPERTIES|HOLDINGS|INVESTMENTS|REALTY|CO|FAMILY|AND)\b/.test(
          name,
        ))
    )
      continue
    const title = (v) =>
      v?.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase()) || null
    const suffixes = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }
    if (!seen.has(name)) {
      const key = type + '_' + (seen.size + 1)
      await emit(
        type,
        company
          ? { name, sunbiz_document_number: null }
          : {
              first_name: title(person[2]),
              last_name: title(person[1]),
              middle_name: suffixes[person[3]] ? null : title(person[3]),
              suffix_name: suffixes[person[4] || person[3]] || null,
              prefix_name: null,
              birth_date: null,
              us_citizenship_status: null,
              veteran_status: null,
            },
        key,
      )
      seen.set(name, key)
    } else if (role !== 'Grantor') continue
    const key = seen.get(name)
    if (role === 'Grantor')
      await link('sales_history_has_' + type, 'sales_history', key)
    else await link(type + '_has_property', key, 'property')
  }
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
  const input = context.input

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
