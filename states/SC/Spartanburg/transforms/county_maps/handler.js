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
    county_name: 'Spartanburg',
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
const url =
  'https://maps.spartanburgcounty.org/server/rest/services/GIS/CAMA_Parcels/FeatureServer/0/query'
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function situs(p) {
  const city = norm(p.StreetCommunity),
    zip = clean(p.StreetZip)
  const street = [p.StreetNumber, p.StreetDirection, p.StreetName]
    .map(norm)
    .filter(Boolean)
    .join(' ')
  if (
    !city ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    /\b(UNK|UNKNOWN|TBD|TBA|NA|NONE|NULL|UNASSIGNED|NOT AVAILABLE|UNINCORPORATED)\b/.test(
      city,
    ) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-\d{4})?$/.test(zip)) ||
    clean(p.StreetHalf) ||
    clean(p.StreetLot) ||
    norm(p.PropertyLocation) !== street + ' ' + city ||
    !/^[1-9]\d*[A-Z]?$/.test(norm(p.StreetNumber)) ||
    !norm(p.StreetName) ||
    (clean(p.StreetDirection) &&
      !/^(N|S|E|W|NW|SW|NE|SE)$/.test(norm(p.StreetDirection)))
  )
    throw invalidSourceRecord;
  const site = siteAddress(street)
  const units = [
    ...norm(p.LegalDescription).matchAll(
      /\b(?:UNIT|APT|SUITE) #?([A-Z0-9-]+)/g,
    ),
  ]
  if (
    units.some((m) => m[1] !== site.unit_identifier) ||
    (p.Units > 1 && !site.unit_identifier)
  )
    throw invalidSourceRecord;
  site.city_name = city
  site.postal_code = zip.slice(0, 5) || null
  site.plus_four_postal_code = zip.slice(6) || null
  return site
}
function transfer(p) {
  if (!Number.isSafeInteger(p.SaleDate) || p.SaleDate <= Date.UTC(1900, 0, 1))
    return null
  const day = new Date(p.SaleDate).toISOString()
  if (!day.endsWith('T00:00:00.000Z') || day.slice(0, 10) === '9999-12-31')
    throw Error('Invalid CAMA sale date')
  const sale = { ownership_transfer_date: day.slice(0, 10) }
  if (p.SaleAmount != null) {
    if (!Number.isFinite(p.SaleAmount) || p.SaleAmount < 0)
      throw Error('Invalid sale amount')
    if (
      !/MULTI[- ]?(?:PARCEL|LOT)|OTHER (?:PROPERTY|PARCEL)|ADDITIONAL PARCEL|\bPARCELS\b|\bLOTS\b|INCLUDES MAP/.test(
        norm(p.LegalDescription + ' ' + p.MiscTxt),
      )
    )
      sale.purchase_price_amount = p.SaleAmount
  }
  return sale
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const list = input.captures.captures
  const r = list[0]?.request,
    q = r?.multiValueQueryString
  const id = q?.where?.[0]?.match(
    /^MAPNUMBER='([1-9]-[0-9A-Z]{2}-[0-9A-Z]{2}-\d{3}\.\d{2})'$/,
  )?.[1]
  if (
    !id ||
    list.length !== 1 ||
    list[0].name !== 'cama' ||
    r.method !== 'GET' ||
    r.url !== url ||
    Object.keys(q).length !== 5 ||
    Object.values(q).some((a) => !Array.isArray(a) || a.length !== 1) ||
    q.outFields?.[0] !== '*' ||
    q.outSR?.[0] !== '4326' ||
    q.returnGeometry?.[0] !== 'true' ||
    q.f?.[0] !== 'json' ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('cama'))
  const feature = data.features?.[0],
    p = feature?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    p?.MAPNUMBER !== id ||
    !Number.isInteger(p.AccountNumber) ||
    p.AccountNumber <= 0 ||
    p.CardCount > 1
  )
    throw invalidSourceRecord;
  const site = situs(p),
    sale = transfer(p)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const source = 'source_http_request_cama'
  async function emit(type, fields, key = type) {
    await writeJson(key, fields)
    await link(type + '_has_source_http_request', key, source)
  }
  await writeJson(source, r)
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents.cama,
  )
  const legal = clean(p.LegalDescription) || null
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type: 'LandParcel',
  }
  if (clean(p.SUBDIVISION)) property.subdivision = clean(p.SUBDIVISION)
  else {
    const match = legal?.match(/^LOT [A-Z0-9-]+ (.+?) SUBDIVISION\b/i)
    if (match) property.subdivision = match[1]
  }
  const use = norm(p.LandUse)
  if (/^RESIDENTIAL/.test(use)) property.property_usage_type = 'Residential'
  else if (/^COMMERCIAL/.test(use)) property.property_usage_type = 'Commercial'
  if (Number.isInteger(p.Units) && p.Units > 0)
    property.number_of_units = p.Units
  if (
    p.YearBuilt >= 1000 &&
    p.YearBuilt < 9999 &&
    Number.isInteger(p.YearBuilt)
  ) {
    property.property_structure_built_year = p.YearBuilt
    if (clean(p.BuildingType)) property.build_status = 'Improved'
  }
  const lotNo = legal?.match(/^LOT ([A-Z0-9-]+)\b/i)?.[1]
  if (lotNo && clean(p.LotNumber) && lotNo !== clean(p.LotNumber))
    throw Error('Conflicting lot')
  const location = {
    lot: clean(p.LotNumber) || lotNo || null,
    township: null,
    range: null,
    section: legal?.match(/\b(?:SECTION|SEC) ([A-Z0-9-]+)\b/i)?.[1] || null,
    block: legal?.match(/\b(?:BLOCK|BLK) ([A-Z0-9-]+)\b/i)?.[1] || null,
    latitude: null,
    longitude: null,
  }
  for (const [type, fields, rel] of [
    ['property', property],
    ['normalized_address', site, 'address'],
    ['location', location, 'location'],
    [
      'file',
      {
        name: 'Spartanburg County CAMA ' + id,
        original_url:
          url +
          '?where=' +
          encodeURIComponent(q.where[0]).replace(/'/g, '%27') +
          '&outFields=%2A&outSR=4326&returnGeometry=true&f=json',
      },
      'file',
    ],
  ]) {
    await emit(type, fields)
    if (rel) await link('property_has_' + rel, 'property', type)
  }
  if (sale) {
    await emit('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
  }
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = feature.geometry?.rings
  if (data.spatialReference?.wkid !== 4326 || !rings?.length)
    throw invalidSourceRecord;
  if (rings.length === 1) {
    const ring = rings[0]
    if (
      ring.length < 4 ||
      JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
      ring.some(
        ([x, y]) =>
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x < -180 ||
          x > 180 ||
          y < -90 ||
          y > 90,
      )
    )
      throw invalidSourceRecord;
    await emit('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres =
    p.Acreage > 0 && norm(p.LandSizeDescription) === 'ACRE'
      ? p.Acreage
      : p.DEEDACREAGE
  if (Number.isFinite(acres) && acres > 0) {
    await emit('lot', {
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
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type:
        acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
    })
    await link('property_has_lot', 'property', 'lot')
  }
  if (sale) {
    const deed = {}
    for (const [k, field] of [
      ['book', 'DeedBook'],
      ['page', 'DeedPage'],
      ['instrument_number', 'InstrumentNumber'],
    ]) {
      const value = clean(p[field])
      if (value && !/^(0+|NA|UNKNOWN|NONE|NULL)$/.test(value)) deed[k] = value
    }
    if (Object.keys(deed).length) {
      await emit('deed', deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
      await link('deed_has_file', 'deed', 'file')
    }
  }
  // CAMA names are surname first. A trailing ampersand indicates additional,
  // unnamed owners. A taxpayer need not be a current owner.
  const owner = clean(p.OwnerName).replace(/ &$/, '')
  const company = /\b(LLC|INC|LTD|LP|CORP|COMPANY|LLP)$/.test(owner)
  const name = owner.match(
    /^([A-Z'-]+) ([A-Z'-]+)(?: ([A-Z'-]+?))?(?: (JR|SR|II|III|IV))?$/,
  )
  const title = (s) =>
    s?.toLowerCase().replace(/(^|[-'])[a-z]/g, (x) => x.toUpperCase()) || null
  let party
  if (company) {
    party = 'company'
    await emit(party, { name: owner, sunbiz_document_number: null })
  } else if (
    name &&
    !/\b(ETAL|ET AL|HEIRS|TRUSTEE|TRUST|ESTATE|BANK|CHURCH|PROPERTIES|COUNTY|CITY|UNKNOWN|ASSOCIATION|PARTNERS|HOLDINGS|CO|LLC|INC|TR|CUSTODIAN|LIFE|DEPT)\b/.test(
      owner,
    )
  ) {
    party = 'person'
    const suffixName = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }
    const middle = suffixName[name[3]] ? null : title(name[3])
    await emit(party, {
      first_name: title(name[2]),
      last_name: title(name[1]),
      middle_name: middle,
      suffix_name: suffixName[name[4] || name[3]] || null,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    })
  }
  if (party) {
    await link(party + '_has_property', party, 'property')
    // The taxpayer's address is a distinct relationship. Never fill a missing situs from it.
    if (
      clean(p.TaxpayerName) === clean(p.OwnerName) &&
      clean(p.State) === 'SC' &&
      /^[A-Z][A-Z '-]*$/.test(norm(p.City)) &&
      !/^(UNKNOWN|NA|NONE|NULL|TBD)$/.test(norm(p.City)) &&
      /^(?!00000|99999)\d{5}(-\d{4})?$/.test(clean(p.Zip))
    ) {
      let mail
      try {
        mail = siteAddress(p.StreetAddress)
      } catch {
        /* P.O. boxes and incomplete mailing lines are not street addresses. */
      }
      if (mail) {
        delete mail.county_name
        mail.city_name = norm(p.City)
        mail.postal_code = clean(p.Zip).slice(0, 5)
        mail.plus_four_postal_code = clean(p.Zip).slice(6) || null
        await emit('normalized_address', mail, 'normalized_address_mail')
        await link(
          party + '_has_mailing_address',
          party,
          'normalized_address_mail',
        )
      }
    }
  }
  if (!clean(p.BuildingType) || !p.CardCount) return
  const exterior = (v) =>
    ({
      BRICK: 'Brick',
      VINYL: 'Vinyl Siding',
      STUCCO: 'Stucco',
      BLOCK: 'Concrete Block',
      'WOOD SIDING': 'Wood Siding',
    })[norm(v)] || null
  const interior = (v) =>
    ({ DRYWALL: 'Drywall', PLASTER: 'Plaster', 'WOOD PANEL': 'Wood Paneling' })[
      norm(v)
    ] || null
  const floor = (v) =>
    ({
      CARPET: 'Carpet',
      LAMINATE: 'Laminate',
      LINOLEUM: 'Linoleum',
      'CERAMIC TILE': 'Ceramic Tile',
      'SHEET VINYL': 'Sheet Vinyl',
      'SOLID HARDWOOD': 'Solid Hardwood',
    })[norm(v)] || null
  const frame = {
    attachment_type: null,
    exterior_wall_condition: null,
    exterior_wall_insulation_type: null,
    subfloor_material: null,
    flooring_condition: null,
    interior_wall_structure_material: null,
    interior_wall_finish_primary: null,
    interior_wall_finish_secondary: null,
    interior_wall_condition: null,
    roof_covering_material: null,
    roof_underlayment_type: null,
    roof_structure_material: null,
    roof_condition: null,
    roof_age_years: null,
    gutters_material: null,
    gutters_condition: null,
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
    secondary_framing_material: null,
    structural_damage_indicators: null,
    architectural_style_type:
      {
        RANCH: 'Ranch',
        COLONIAL: 'Colonial',
        CONTEMPORARY: 'Contemporary',
        VICTORIAN: 'Victorian',
      }[norm(p.DesignCode)] || null,
    number_of_stories: /^[1-9]\d*(?:\.\d+)?$/.test(clean(p.StoryHeight))
      ? Number(p.StoryHeight)
      : null,
    foundation_type:
      norm(p.Foundation) === 'SLAB'
        ? 'Slab on Grade'
        : norm(p.Basement) === 'CRAWL'
          ? 'Crawl Space'
          : null,
    foundation_material:
      { BLOCK: 'Concrete Block', BRICK: 'Brick', STONE: 'Stone' }[
        norm(p.Foundation)
      ] || null,
    roof_design_type:
      {
        GABLE: 'Gable',
        HIP: 'Hip',
        FLAT: 'Flat',
        MIXED: 'Combination',
        GAMBREL: 'Gambrel',
        SHED: 'Shed',
      }[norm(p.RoofStructure)] || null,
    roof_material_type:
      {
        'COMP SHINGLE': 'Composition',
        METAL: 'Metal',
        SHINGLE: 'Shingle',
        TILE: 'Tile',
      }[norm(p.RoofCover)] || null,
    exterior_wall_material_primary: exterior(p.PrimaryExternalWallType),
    exterior_wall_material_secondary: exterior(p.SecondaryExternalWallType),
    interior_wall_surface_material_primary: interior(p.PrimaryInteriorWallType),
    interior_wall_surface_material_secondary: interior(
      p.SecondaryInteriorWallType,
    ),
    flooring_material_primary: floor(p.PrimaryFloors),
    flooring_material_secondary: floor(p.SecondaryFloors),
    primary_framing_material:
      { WOOD: 'Wood Frame', STEEL: 'Steel Frame', MASONRY: 'Masonry' }[
        norm(p.Frame)
      ] || null,
  }
  const utilities = [p.Utility1, p.Utility2, p.Utility3].map(norm)
  const heating = [p.HeatType, p.SecondaryHeatType, p.HeatFuel].map(norm)
  const utility = {
    public_utility_type: null,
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
    heating_system_type: heating.includes('HEAT PUMP')
      ? 'HeatPump'
      : heating.includes('CENTRAL HEAT')
        ? 'Central'
        : null,
    heating_fuel_type:
      {
        ELECTRIC: 'Electric',
        'NATURAL GAS': 'NaturalGas',
        PROPANE: 'Propane',
        OIL: 'Oil',
        WOOD: 'Wood',
      }[norm(p.HeatFuel)] || null,
    cooling_system_type: heating.includes('CENTRAL AIR')
      ? 'CentralAir'
      : heating.includes('WINDOW AC')
        ? 'WindowAirConditioner'
        : null,
    sewer_type: utilities.includes('SEPTIC')
      ? 'Septic'
      : utilities.includes('PUBLIC SEWER') || utilities.includes('ALL PUBLIC')
        ? 'Public'
        : null,
    water_source_type: utilities.includes('WELL')
      ? 'Well'
      : utilities.includes('PUBLIC WATER') || utilities.includes('ALL PUBLIC')
        ? 'Public'
        : null,
  }
  for (const [kind, fields] of [
    ['structure', frame],
    ['utility', utility],
  ]) {
    if (!Object.values(fields).some((v) => v != null)) continue
    await emit(kind, fields)
    await link('property_has_' + kind, 'property', kind)
  }
  let index = 0
  for (const [kind, n] of [
    ['Bedroom', p.BedRooms],
    ['Full Bathroom', p.FullBaths],
    ['Half Bathroom / Powder Room', p.HalfBaths],
  ]) {
    if (n == null) continue
    if (!Number.isInteger(n) || n < 0 || n > 100)
      throw Error('Invalid room count')
    for (let i = 0; i < n; i++) {
      const key = 'layout_' + ++index
      await emit(
        'layout',
        {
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
          space_type: kind,
          space_type_index: String(index),
          is_finished: true,
          is_exterior: false,
        },
        key,
      )
      await link('property_has_layout', 'property', key)
    }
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
