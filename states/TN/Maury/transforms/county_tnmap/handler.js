// Tennessee Comptroller OLG Land Use. Request all parcel attributes except
// the Street View URL, which contains a third-party credential.
const layer =
  'https://tnmap.tn.gov/arcgis/rest/services/ENVIRONMENTAL/COMPTROLLER_OLG_LANDUSE/MapServer/2/query'
const fields =
  'AADT_2015,AADT_2016,AADT_2017,AADT_2018,ACRESINFLOOD,ADDRESS,APPRAISAL,BORDERSRAILROAD,CITY,CMAP,COUNTY,DEVELOPMENTOPPORTUNITIES,EFFYRBLT,ELEC,EMPLOYMENTHUB,FLOODPLAIN,GAS,GISLINK,GOOGLESAT,GP,HOUSEINFLOODPLAIN,IMPVALUE,INTERSTATEACCESSTENMINUTES,LANDVALUE,LINK,LU_ACRES,LU_CLASSIFICATION,MAJORROADFRONTAGE,NUMBUILDINGS,NUMOFCARDS,NUMOFMH,OBJECTID,PARCEL,PEROFPARCELINFLOOD,POPGROWTHAREA,RETAILACCESSFIFTEENMINUTES,SEARCH,STATE,SUBNAME,SUM_SFLA,Shape.STArea(),Shape.STLength(),WATERSEWER,YRBLT,ZIP'
const valid = (id) => typeof id === 'string' && /^060(?!000)\d{3}[ A-Z] [ A-Z] \d{5}$/.test(id)
const query = (id) => ({
  where: [`COUNTY='MAURY' AND GISLINK='${id}'`],
  outFields: [fields],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pike Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  )
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s)
function address(number, pre, name, type, post, unit, city, zip, state = 'TN') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) \d+(?:-?[A-Z])?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number: /^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) (\d+(?:-?[A-Z])?)$/.exec(name)?.[1] ?? null,
  }
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)
  const separate = clean(a.unit)
  const unit = marker.exec(separate)?.[1] || separate
  if (inline && separate && inline[1] !== unit) throw invalidSourceRecord;
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw invalidSourceRecord;

  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : ''
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : ''
  const type = suffix(words.at(-1)) ? words.pop() : ''
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Maury',
  }
}

function select(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const { attributes: p, geometry } = data.features[0]
  if (
    !p ||
    p.COUNTY !== 'MAURY' ||
    p.STATE !== 'TN' ||
    p.GISLINK !== id ||
    p.PARCEL !== id.slice(-5) ||
    clean(p.CMAP) !== id.slice(3, 7).trim() ||
    clean(p.GP) !== id[8].trim() ||
    p.LINK !== 'https://www.assessment.cot.tn.gov/TPAD/Parcel/GIS?GISlink=' + id ||
    Object.hasOwn(p, 'STREETVIEW')
  )
    throw invalidSourceRecord;
  if (
    typeof p.CITY !== 'string' ||
    !clean(p.CITY) || /\bCOUNTY\b/.test(clean(p.CITY)) ||
    (p.ZIP != null &&
      (typeof p.ZIP !== 'string' || (clean(p.ZIP) && !/^3[78]\d{3}(?:-\d{4})?$/.test(p.ZIP)))) ||
    typeof p.ADDRESS !== 'string'
  )
    throw invalidSourceRecord;
  const site = siteOf({
    street: p.ADDRESS,
    city: p.CITY,
    zip: clean(p.ZIP) || null,
    state: p.STATE,
  })
  const rings = geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    !rings?.length ||
    rings.some(
      (ring) =>
        ring.length < 4 ||
        ring[0].join() !== ring.at(-1).join() ||
        ring.some(
          ([x, y]) =>
            !(
              Number.isFinite(x) &&
              Number.isFinite(y) &&
              x > -87.41 &&
              x < -86.76 &&
              y > 35.38 &&
              y < 35.87
            ),
        ),
    )
  )
    throw invalidSourceRecord;
  return { p, site, rings }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [c, ...extra] = input.captures.captures
  const q = c?.request?.multiValueQueryString
  const id = /^COUNTY='MAURY' AND GISLINK='([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (
    !valid(id) ||
    extra.length ||
    c.name !== 'landuse' ||
    c.request.url !== layer ||
    c.request.method !== 'GET' ||
    c.request.body != null ||
    Object.keys(q).length !== 5 ||
    Object.entries(query(id)).some(
      ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
    ) ||
    !input.capture_documents?.landuse
  )
    throw invalidSourceRecord;
  const { p, site, rings } = select(JSON.parse(await readCapture('landuse')), id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.landuse,
  )

  await emit('normalized_address', site)
  const use = clean(p.LU_CLASSIFICATION)
  const property = {
    parcel_identifier: p.GISLINK,
    property_legal_description_text: null,
    property_type:
      { 1: 'SingleFamily', 2: 'SingleFamily', 3: 'Duplex', 4: 'MultipleFamily', 5: 'MobileHome' }[
        use
      ] || 'LandParcel',
  }
  if (['1', '2', '3', '4', '5', '7'].includes(use)) property.property_usage_type = 'Residential'
  if (use === '6') property.property_usage_type = 'MobileHomePark'
  if (['11', '12', '13', '14', '15', '16'].includes(use))
    property.property_usage_type = 'Commercial'
  if (['21', '22'].includes(use)) property.property_usage_type = 'Industrial'
  // Published layer 2 unique-value renderer groups 61–65 and 71–75.
  if (/^6[1-5]$/.test(use)) property.property_usage_type = 'Agricultural'
  if (/^7[1-5]$/.test(use)) property.property_usage_type = 'TimberLand'
  if (/^5[1-3]$/.test(use) && !p.NUMBUILDINGS && !p.IMPVALUE) property.property_type = 'VacantLand'
  if (use === '41') property.property_usage_type = 'Utility'
  if (use === '3')
    Object.assign(property, {
      number_of_units: 2,
      number_of_units_type: 'Two',
      structure_form: 'Duplex',
    })
  if (p.NUMBUILDINGS > 0 || p.IMPVALUE > 0) property.build_status = 'Improved'
  if (p.NUMBUILDINGS === 1) {
    for (const [k, target] of [
      ['YRBLT', 'property_structure_built_year'],
      ['EFFYRBLT', 'property_effective_built_year'],
    ]) {
      if (Number.isInteger(p[k]) && p[k] >= 1700 && p[k] <= new Date().getUTCFullYear())
        property[target] = p[k]
    }
  }
  if (Number.isSafeInteger(p.SUM_SFLA) && p.SUM_SFLA > 0)
    property.livable_floor_area = String(p.SUM_SFLA)
  if (clean(p.SUBNAME) && !invalid.test(clean(p.SUBNAME))) property.subdivision = p.SUBNAME.trim()
  await emit('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', { township: null, range: null, section: null, block: null, lot: null })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Tennessee Comptroller OLG Land Use, Maury County',
    original_url: input.captures.sourceUrl.replaceAll("'", '%27'),
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: p.GISLINK })
  await link('property_has_parcel', 'property', 'parcel')
  // ArcGIS polygons use clockwise exteriors. Preserve every exterior as
  // its own geometry. An interior ring cannot be represented as a parcel.
  const clockwise = (ring) => {
    const [x0, y0] = ring[0]
    let twiceArea = 0
    for (let i = 1; i < ring.length; i++) {
      const [x, y] = ring[i - 1],
        [nx, ny] = ring[i]
      twiceArea += (x - x0) * (ny - y0) - (nx - x0) * (y - y0)
    }
    return twiceArea < 0
  }
  if (rings.every(clockwise)) {
    for (const [index, ring] of rings.entries()) {
      const name = 'geometry_' + index
      await emit(
        'geometry',
        { polygon: ring.map(([longitude, latitude]) => ({ latitude, longitude })) },
        name,
      )
      await link('parcel_has_geometry', 'parcel', name)
    }
  }
  const acres = p.LU_ACRES
  if (Number.isFinite(acres) && acres > 0) {
    const lot = {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: Math.round(acres * 43560),
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    }
    lot.lot_size_acre = acres
    lot.lot_type = acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  if (Number.isInteger(p.NUMBUILDINGS) && p.NUMBUILDINGS > 0) {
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
    structure.number_of_buildings = p.NUMBUILDINGS

    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  const utility = {
    cooling_system_type: null,
    heating_system_type: null,
    public_utility_type: null,
    sewer_type: null,
    water_source_type: null,
    plumbing_system_type: null,
    plumbing_system_type_other_description: null,
    electrical_panel_capacity: null,
    electrical_wiring_type: null,
    hvac_condensing_unit_present: null,
    electrical_wiring_type_other_description: null,
    solar_panel_type: null,
    solar_panel_type_other_description: null,
    smart_home_features: null,
    smart_home_features_other_description: null,
    hvac_unit_condition: null,
    hvac_unit_issues: null,
  }
  const [water, sewer] = clean(p.WATERSEWER).replace(/^\d+ /, '').split('/')
  utility.water_source_type = { PUBLIC: 'Public', WELL: 'Well' }[water] ?? null
  utility.sewer_type = { PUBLIC: 'Public', SEPTIC: 'Septic' }[sewer] ?? null
  // The schema allows only one availability value. Prefer electricity where reported.
  if (/^\d+ PUBLIC$/.test(clean(p.ELEC))) utility.public_utility_type = 'ElectricityAvailable'
  else if (/PUBLIC - NATURAL GAS/.test(clean(p.GAS)))
    utility.public_utility_type = 'NaturalGasAvailable'
  if (utility.public_utility_type || utility.water_source_type || utility.sewer_type) {
    await emit('utility', utility)
    await link('property_has_utility', 'property', 'utility')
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
