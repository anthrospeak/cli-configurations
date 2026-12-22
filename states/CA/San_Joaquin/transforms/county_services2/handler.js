const url =
  'https://services2.arcgis.com/GQhSReJEO6f7tsvy/ArcGIS/rest/services/Parcels/FeatureServer/0/query'
const valid = (id) => typeof id === 'string' && /^(?!00000000)\d{8}$/.test(id)
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function query(id) {
  return {
    where: ["APN='" + id + "'"],
    outFields: ['*'],
    f: ['json'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
  }
}
function address(p) {
  const number = clean(p.SITUSNUMBER),
    street = clean(p.SITUSTREET)
  const direction = clean(p.SITUSDIRECTION),
    type = clean(p.SITUSTYPE)
  const unit = clean(p.SITUSUNIT),
    zip = clean(p.SITUSZIP)
  const postal = /^(9[0-6]\d{3})(?:-(\d{4}))?$/.exec(zip)
  const bad =
    /\b(?:UNKNOWN|UNK|UNNAMED|UNASSIGNED|NONE|NULL|TBD|TBA|VACANT|UNAVAILABLE|INVALID|NA|N A|REDACTED|WITHHELD|MULTIPLE|VARIOUS|PLACEHOLDER|NOT ASSIGNED|NOT AVAILABLE|NO (?:STREET|SITUS|ADDRESS)|TEST|BOX|APT|SPACE|LOT|BLDG|STE|SUITE|UNIT|X+)\b/
  const suffix =
    { AV: 'Ave', BL: 'Blvd', WY: 'Way', CI: 'Cir', HY: 'Hwy', PK: 'Pkwy' }[type] ??
    'Ave Blvd St Dr Rd Hwy Ct Way Pl Ln Cir Ter Trl Pkwy Aly Cv Loop Sq Row Pass Run Plz Park Path'
      .split(' ')
      .find((x) => x.toUpperCase() === type)
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    bad.test(street) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(street) ||
    !suffix ||
    (direction && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(direction)) ||
    (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit))) ||
    (zip && !postal) ||
    !Object.hasOwn(p, 'SITUSUNIT')
  )
    throw invalidSourceRecord;
  // SITUSCITY contains opaque locality codes. FULL_ADDRESS is a mailing address.
  return {
    street_number: number,
    street_name: street,
    street_suffix_type: suffix,
    street_pre_directional_text: direction || null,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: null,
    county_name: 'San Joaquin',
    state_code: 'CA',
    country_code: 'US',
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
  }
}
function check(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw invalidSourceRecord;
  const { attributes: p, centroid, geometry } = data.features[0]
  if (
    p.APN !== id ||
    p.MPTS_FEEPARCEL !== id + '0000' ||
    p.MPTS_ASMT_NUMBER !== id + '0000' ||
    p.LINK !== id.slice(0, 6) + '0' + id.slice(6) ||
    p.RETIRE_CODE !== 0 ||
    clean(p.PROP_RETIRE_DATE)
  )
    throw invalidSourceRecord;
  if (p.USECODE && p.USECODE_1 && p.USECODE !== p.USECODE_1) throw Error('Conflicting land uses')
  return { p, site: address(p), centroid, geometry }
}

function point(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < -122 || x > -120 || y < 37 || y > 39)
    throw Error('Invalid parcel coordinate')
  return { longitude: x, latitude: y }
}
function assessment(p) {
  const year = p.VALUE_ROLL_YEAR
  if (!/^(19|20)\d\d$/.test(year)) throw invalidSourceRecord;
  const parts = [p.STRUCTURE_VALUE, p.FIXED_EQUIP_VALUE, p.TREE_VINE_VALUE]
  const land = p.LAND_VALUE,
    improvements = p.IMPROVEMENT_VALUE
  for (const v of [...parts, land, improvements, p.PERS_PROP_VALUE])
    if (v != null && (!Number.isSafeInteger(v) || v < 0))
      throw Error('Invalid assessment component')
  if (land == null && improvements == null && p.STRUCTURE_VALUE == null)
    throw Error('No assessment')
  const complete = parts.every(Number.isSafeInteger)
  if (complete && improvements != null && parts.reduce((a, b) => a + b) !== improvements)
    throw Error('Conflicting improvement values')
  const tax = {
    tax_year: Number(year),
    property_land_amount: land ?? null,
    property_building_amount: improvements ?? p.STRUCTURE_VALUE ?? null,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
  // Gross real property only, before exemptions. Never count fixtures or crops twice.
  if (complete && land != null && improvements != null && p.PERS_PROP_VALUE === 0)
    tax.property_assessed_value_amount = land + improvements
  return tax
}
function property(p) {
  const use = clean(p.DESCRIPTION),
    category = clean(p.CATEGORY)
  const prop = {
    property_type: 'LandParcel',
    parcel_identifier: p.APN,
    property_legal_description_text: null,
  }
  const tract = /^(LOT \d+ +(.+?) TRACT \d+) *\*\*/.exec(clean(p.APNHISTORY))
  if (tract) {
    prop.property_legal_description_text = tract[1]
    prop.subdivision = tract[2]
  }
  const usage = {
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    AGRICULTURAL: 'Agricultural',
    INDUSTRIAL: 'Industrial',
  }[category]
  if (usage) prop.property_usage_type = usage
  if (/^DRY GRAZE\b/.test(use)) prop.property_usage_type = 'GrazingLand'
  if (/\bVINEYARD\b/.test(use)) prop.property_usage_type = 'VineyardWinery'
  if (/\bOFFICE CONDOMIN/.test(use)) prop.property_usage_type = 'OfficeBuilding'
  if (/\bCONDOMIN(?:IUM|UM)\b/.test(use)) prop.ownership_estate_type = 'Condominium'
  if (p.STRUCTURE_VALUE > 0) prop.build_status = 'Improved'
  else if (/\bVAC(?:ANT)? HOMESITE\b/.test(use) && p.IMPROVEMENT_VALUE === 0)
    prop.build_status = 'VacantLand'
  if (/^(?:18|19|20)\d\d$/.test(clean(p.YEAR_BUILT)))
    prop.property_structure_built_year = Number(p.YEAR_BUILT)
  if (/^[1-9]\d*$/.test(clean(p.NUMBER_UNITS))) prop.number_of_units = Number(p.NUMBER_UNITS)
  // Aggregate area does not establish a finish or location for each room.
  // The layout schema requires both. Keep room counts in the source capture.
  if (p.TOTALLIV_AREA > 0) prop.livable_floor_area = String(p.TOTALLIV_AREA)
  return prop
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const records = input.captures.captures
  const request = records[0]?.request,
    q = request?.multiValueQueryString
  const data = JSON.parse(await readCapture('parcel'))
  const id = data.features?.[0]?.attributes?.APN
  const expected = query(id)
  if (
    records.length !== 1 ||
    records[0].name !== 'parcel' ||
    request?.method !== 'GET' ||
    request.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k])) ||
    (input.parcel_id != null && input.parcel_id !== id)
  )
    throw invalidSourceRecord;
  const { p, site, centroid, geometry } = check(data, id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(name, value, type = name) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  await emit('property', property(p))
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const center = point(centroid.x, centroid.y)
  await emit('location', { ...center, section: null, township: null, range: null, block: null })
  await link('property_has_location', 'property', 'location')
  await emit('tax', assessment(p))
  await link('property_has_tax', 'property', 'tax')
  await emit('file', {
    name: 'San Joaquin County assessment roll ' + p.VALUE_ROLL_YEAR + ' APN ' + id,
    original_url:
      url +
      '?' +
      Object.entries(q)
        .map(
          ([k, v]) =>
            k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
        )
        .join('&'),
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const shape = { ...center }
  if (!geometry?.rings?.length) throw invalidSourceRecord;
  // The destination has room for one ring, never flatten holes or omit islands.
  if (geometry.rings.length === 1) {
    const ring = geometry.rings[0]
    if (ring.length < 4 || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)))
      throw invalidSourceRecord;
    shape.polygon = ring.map(([x, y]) => point(x, y))
  }
  await emit('geometry', shape)
  await link('parcel_has_geometry', 'parcel', 'geometry')
  // One square foot is a placeholder on individual condominium records.
  const area = p.LANDSIZE_SQFT > 1 ? p.LANDSIZE_SQFT : null
  const acres = p.LANDSIZE_ACRES > 0 ? p.LANDSIZE_ACRES : null
  if (area || acres) {
    if (area && acres && Math.abs(area - acres * 43560) > 219)
      throw invalidSourceRecord;
    await emit('lot', {
      lot_area_sqft: area,
      lot_size_acre: acres,
      lot_type:
        (area ?? acres * 43560) > 10890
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
  if (p.STORIES > 0) {
    await emit('structure', {
      number_of_stories: p.STORIES,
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
    })
    await link('property_has_structure', 'property', 'structure')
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
