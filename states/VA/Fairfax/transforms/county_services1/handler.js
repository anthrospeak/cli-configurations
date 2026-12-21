// Tables of the same Fairfax County DTA assessment record. PARID spacing is significant.
const tables = {
  legal: 'Legal_Data',
  parcel: 'Parcels_Data',
  dwelling: 'Dwelling_Data',
  addition: 'Dwelling_Addition_Data',
  land: 'Land_Data',
  commercial: 'Commercial_Data',
  sales: 'Sales_Data',
  assessment: 'Assessed_Values',
}
const base =
  'https://services1.arcgis.com/ioennV6PpG5Xodq0/arcgis/rest/services/Tax_Administration_Real_Estate_'
const endpoint = (name) => base + tables[name] + '/FeatureServer/0/query'
const validId = (id) =>
  typeof id === 'string' &&
  /^\d{4}[ T][A-Z0-9 -]{3,24}[A-Z0-9]$/.test(id) &&
  !/^0{4} /.test(id)
function check(data, name, id) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  const rows = data.features.map((f) => f.attributes)
  if (
    (['legal', 'parcel'].includes(name) && rows.length !== 1) ||
    (name === 'assessment' && rows.length > 1)
  )
    throw invalidSourceRecord;
  if (
    rows.some((r) => r.PARID !== id || !Number.isSafeInteger(r.OBJECTID)) ||
    new Set(rows.map((r) => r.OBJECTID)).size !== rows.length
  )
    throw invalidSourceRecord;
  return rows
}

const clean = (s) => s?.trim().replace(/\s+/g, ' ').toUpperCase() || ''
function address(r, legal, usage) {
  const city = clean(r.CITYNAME),
    street = clean(r.ADRSTR),
    zip = clean(r.ZIP1)
  const bad =
    /\b(?:UNKNOWN|UNK|UNNAMED|UNASSIGNED|UNAVAILABLE|UNDETERMINED|VACANT|VARIOUS|TBD|NONE|NULL|MULTIPLE|UNDEFINED|NO ADDRESS|NOT AVAILABLE|NOT ASSIGNED|PO BOX)\b/
  const number = String(r.ADRNO)
  if (
    !/^[1-9]\d{0,5}$/.test(number) ||
    clean(r.ADRPRE) ||
    !street ||
    /\b(?:ST|AVE|DR|LN|CT|RD|BLVD|CIR) \d+\b/.test(street) ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    !/[A-Z]/.test(street) ||
    bad.test(street) ||
    /\b(?:APT|UNIT|SUITE|STE)\b/.test(street) ||
    !city ||
    !/[A-Z]/.test(city) ||
    !/^[A-Z '-]+$/.test(city) ||
    bad.test(city) ||
    /^(?:CITY OF |.* CITY$)/.test(city) ||
    !/^(?:20|22)\d{3}(?:-\d{4})?$/.test(zip) ||
    !/^[1-9A-Z][A-Z0-9]{4}$/.test(clean(r.TAXDIST)) ||
    /\bCITY OF (FAIRFAX|FALLS CHURCH|ALEXANDRIA)\b/.test(clean(r.TAXDIST_DESC))
  )
    throw invalidSourceRecord;
  const suffix = clean(r.ADRSUF)
  const street_suffix_type =
    'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'
      .split(' ')
      .find((s) => s.toUpperCase() === suffix)
  const pre = clean(r.ADRDIR),
    post = clean(r.ADRSUF2)
  if (
    !street_suffix_type ||
    [pre, post].some((d) => d && !/^(?:[NS][EW]?|[EW])$/.test(d))
  )
    throw Error('Unsupported street type or direction')
  // A legal unit and a house number suffix are distinct unless explicitly corroborated.
  const extra = clean(r.ADRADD)
  const units = [
    ...legal.matchAll(/\b(?:UNIT|UN|APT|SUITE|STE)\s+#?([A-Z0-9-]+)\b/g),
  ].map((m) => m[1])
  if (
    new Set(units).size > 1 ||
    /\b(?:UNITS|APTS)\b|\b(?:UNIT|UN|APT|SUITE|STE)\s+#?[A-Z0-9-]+(?:[,&/]|\s+(?:&|AND|THRU|TO|\d+|[A-Z])\b)/.test(
      legal,
    )
  )
    throw invalidSourceRecord;
  const unit = units[0]
  if (
    unit &&
    (bad.test(unit) ||
      /^0+$/.test(unit) ||
      !/^([A-Z0-9]+-)*[A-Z0-9]+$/.test(unit))
  )
    throw invalidSourceRecord;
  if (
    (/\b(?:CONDO|CONDOMINIUM|APT|UNIT|UN|STE|SUITE)\b/.test(
      legal + ' ' + usage,
    ) &&
      !unit) ||
    (extra &&
      (!/^[A-Z]$/.test(extra) ||
        !unit ||
        (unit !== extra && unit !== number + '-' + extra)))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'VA',
    county_name: 'Fairfax',
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: street,
    street_suffix_type,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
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
  const id = captures
    .find((c) => c.name === 'legal')
    ?.request.multiValueQueryString.where[0].match(/^PARID='([^']+)'$/)?.[1]
  if (
    !validId(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    ) ||
    captures.length !== Object.keys(tables).length
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const data = {}
  for (const name of Object.keys(tables)) {
    const request = captures.find((c) => c.name === name)?.request
    if (
      request?.url !== endpoint(name) ||
      request.method !== 'GET' ||
      request.multiValueQueryString.where?.length !== 1 ||
      request.multiValueQueryString.where[0] !== "PARID='" + id + "'" ||
      Object.keys(request.multiValueQueryString).length !== 4 ||
      request.multiValueQueryString.outFields?.join() !== '*' ||
      request.multiValueQueryString.returnGeometry?.join() !== 'false' ||
      request.multiValueQueryString.f?.join() !== 'json'
    )
      throw invalidSourceRecord;
    data[name] = check(JSON.parse(await readCapture(name)), name, id)
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
  }
  const [l] = data.legal,
    [p] = data.parcel
  // The assessed values table carries its own finalized year, independently of the working roll.
  if (
    !Number.isInteger(l.TAXYR) ||
    l.TAXYR < 1900 ||
    Object.entries(data).some(
      ([name, rows]) =>
        !['assessment', 'dwelling'].includes(name) &&
        rows.some((r) => r.TAXYR !== l.TAXYR),
    )
  )
    throw invalidSourceRecord;
  async function emit(type, key, value, ...sources) {
    await writeJson(key, value)
    for (const source of sources)
      await link(
        type + '_has_source_http_request',
        key,
        'source_http_request_' + source,
      )
    if (type !== 'property' && type !== 'deed')
      await link(
        'property_has_' + (type === 'normalized_address' ? 'address' : type),
        'property',
        key,
      )
  }
  const legal = [l.LEGAL1, l.LEGAL2, l.LEGAL3]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const usage = clean(p.LUC_DESC)
  const site = address(l, legal, usage)
  const prop = {
    parcel_identifier: l.PARID,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  const sources = ['legal', 'parcel']
  if (/^TOWNHOUSE IN /.test(usage))
    Object.assign(prop, {
      property_type: 'Townhouse',
      structure_form: 'TownhouseRowhouse',
    })
  if (usage === 'SINGLE-FAMILY, DETACHED')
    Object.assign(prop, {
      property_type: 'SingleFamily',
      structure_form: 'SingleFamilyDetached',
    })
  if (/^DUPLEX,/.test(usage))
    Object.assign(prop, { property_type: 'Duplex', structure_form: 'Duplex' })
  if (
    /^(GARDEN STYLE CONDOMINIUM|(?:HIGH|MEDIUM) RISE APARTMENTS CONDO)/.test(
      usage,
    )
  )
    Object.assign(prop, {
      property_type: 'Condominium',
      ownership_estate_type: 'Condominium',
      structure_form: 'ApartmentUnit',
    })
  if (prop.property_type !== 'LandParcel')
    prop.property_usage_type = 'Residential'
  if (usage === 'VACANT LAND')
    Object.assign(prop, {
      build_status: 'VacantLand',
      property_type: 'VacantLand',
    })
  if (
    /^(?:SUPER REGIONAL CENTER|OTHER RETAIL|GENERAL MED\/HI RISE OFF|LOW RISE OFFICE)/.test(
      usage,
    )
  ) {
    if (usage.includes('OFF')) prop.property_type = 'Building'
    prop.property_usage_type = usage.startsWith('SUPER REGIONAL')
      ? 'ShoppingCenterRegional'
      : usage.includes('OFF')
        ? 'OfficeBuilding'
        : 'RetailStore'
  }
  if (Number.isInteger(p.LIVUNIT) && p.LIVUNIT > 0) {
    prop.number_of_units = p.LIVUNIT
    if (p.LIVUNIT <= 4)
      prop.number_of_units_type = ['One', 'Two', 'Three', 'Four'][p.LIVUNIT - 1]
  }
  if (p.ZONING_DESC?.trim()) prop.zoning = p.ZONING_DESC.trim()
  const lot = legal.match(
    /\b(?:LT|LOT) ([A-Z0-9-]+)(?= (?:SEC|SECTION|BLK|BLOCK)\b|$)/,
  )?.[1]
  const block = legal.match(/\b(?:BLK|BLOCK) ([A-Z0-9-]+)\b/)?.[1]
  if (lot && /^.+? (?:LT|LOT) /.test(legal))
    prop.subdivision = legal.split(/ (?:LT|LOT) /)[0]
  // DTA future dwelling rows can contain a sentinel year and nominal one-digit area.
  const houses = data.dwelling.filter(
    (d) =>
      d.YRBLT !== 1700 &&
      !/FUTURE DWELLING/.test(clean(d.USER6)) &&
      !(d.SFLA > 0 && d.SFLA < 10),
  )
  if (houses.length && usage === 'VACANT LAND')
    throw Error('Conflicting land use and dwelling')
  if (houses.length === 1 && !data.commercial.length) {
    const [d] = houses
    sources.push('dwelling')
    if (d.YRBLT > 1700 && d.YRBLT <= l.TAXYR)
      prop.property_structure_built_year = d.YRBLT
    if (d.EFFYR > 1700 && d.EFFYR <= l.TAXYR)
      prop.property_effective_built_year = d.EFFYR
    if (d.SFLA > 0 && prop.property_structure_built_year)
      prop.build_status = 'Improved'
  }
  if (data.commercial.length === 1 && !data.dwelling.length) {
    const [building] = data.commercial
    if (building.YRBLT > 1700 && building.YRBLT <= l.TAXYR) {
      prop.property_structure_built_year = building.YRBLT
      if (building.BUSLA > 0) prop.build_status = 'Improved'
      sources.push('commercial')
    }
  }
  await emit('property', 'property', prop, ...sources)
  await emit(
    'normalized_address',
    'normalized_address',
    site,
    'legal',
    'parcel',
  )
  await emit(
    'location',
    'location',
    {
      lot: lot || null,
      block: block || null,
      section: null,
      township: null,
      range: null,
    },
    'legal',
  )

  await emit(
    'parcel',
    'parcel',
    { parcel_identifier: l.PARID },
    'legal',
    'parcel',
  )
  const [land] = data.land
  const single = data.land.length === 1
  if (single && l.SQFT > 0 && land.SF > 0 && land.SF !== l.SQFT)
    throw Error('Conflicting lot areas')
  if (
    single &&
    l.ACRES > 0 &&
    land.ACRES > 0 &&
    Math.abs(l.ACRES - land.ACRES) > 0.0001
  )
    throw Error('Conflicting acreage')
  const feet = l.SQFT || (single ? land.SF : null),
    acres = l.ACRES || (single ? land.ACRES : null)
  if (feet > 0 || acres > 0) {
    if (
      feet > 0 &&
      acres > 0 &&
      Math.abs(feet - 43560 * acres) > Math.max(3, feet * 0.01)
    )
      throw Error('Lot acreage conflict')
    const lotData = {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    }
    lotData.lot_area_sqft = feet || null
    lotData.lot_size_acre = acres || null
    lotData.lot_type = (feet ? feet > 10890 : acres > 0.25)
      ? 'GreaterThanOneQuarterAcre'
      : 'LessThanOrEqualToOneQuarterAcre'
    await emit('lot', 'lot', lotData, 'legal', ...(single ? ['land'] : []))
  }
  const utils = {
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
  if (clean(p.UTIL1_DESC) === 'WATER CONNECTED')
    utils.water_source_type = 'Public'
  if (clean(p.UTIL2_DESC) === 'SEWER CONNECTED') utils.sewer_type = 'Public'
  if (
    clean(p.UTIL2_DESC) === 'SEWER AVAILABLE' &&
    clean(p.UTIL1_DESC) === 'WATER NOT AVAILABLE'
  )
    utils.public_utility_type = 'SewerAvailable'
  if (['GAS CONNECTED', 'GAS AVAILABLE'].includes(clean(p.UTIL3_DESC)))
    utils.public_utility_type = 'NaturalGasAvailable'
  const [dw] = houses
  const house = houses.length === 1 && !data.commercial.length
  if (house && clean(dw.HEAT_DESC) === 'CENTRAL A/C')
    utils.cooling_system_type = 'CentralAir'
  if (house && clean(dw.HEAT_DESC) === 'CENTRAL')
    utils.heating_system_type = 'Central'
  if (Object.values(utils).some(Boolean))
    await emit(
      'utility',
      'utility',
      utils,
      'parcel',
      ...(utils.cooling_system_type || utils.heating_system_type
        ? ['dwelling']
        : []),
    )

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
  if (prop.structure_form === 'TownhouseRowhouse')
    structure.attachment_type = 'Attached'
  if (prop.structure_form === 'SingleFamilyDetached')
    structure.attachment_type = 'Detached'
  const material = {
    VINYL: 'Vinyl Siding',
    'VINYL SIDING': 'Vinyl Siding',
    BRICK: 'Brick',
    STUCCO: 'Stucco',
    'ALUMINUM SIDING': 'Metal Siding',
    'ALUMINUM W/ BRICK TRIM': 'Metal Siding',
    'WOOD SIDING': 'Wood Siding',
    'CONCRETE BLOCK': 'Concrete Block',
  }
  if (house) {
    const wall = clean(dw.EXTWALL_DESC)
    structure.exterior_wall_material_primary = material[wall] || null
    if (wall === 'ALUMINUM W/ BRICK TRIM')
      structure.exterior_wall_material_secondary = 'Brick Accent'
    if (clean(dw.USER13_DESC) === 'COMPOSITION SHINGLE')
      structure.roof_material_type = 'Composition'
    const stories = clean(dw.STYLE_DESC).match(/^(\d+)( 1\/2)? STORY$/)
    if (stories)
      structure.number_of_stories = Number(stories[1]) + (stories[2] ? 0.5 : 0)
    if (clean(dw.BSMT_DESC) === 'FULL')
      structure.foundation_type = 'Full Basement'
    if (clean(dw.BSMT_DESC) === 'PARTIAL')
      structure.foundation_type = 'Partial Basement'
  }
  const business = data.commercial.length === 1 && !data.dwelling.length
  if (business) {
    const [c] = data.commercial
    if (['METAL/STEEL FRAME', 'STEEL FRAME'].includes(clean(c.USER3_DESC)))
      structure.primary_framing_material = 'Steel Frame'
    if (clean(c.USER4_DESC) === 'METAL')
      structure.exterior_wall_material_primary = 'Metal Siding'
    structure.exterior_wall_material_primary =
      material[clean(c.USER4_DESC)] || structure.exterior_wall_material_primary
    if (clean(c.USER6_DESC) === 'METAL') structure.roof_material_type = 'Metal'
    if (/^[1-9]\d*$/.test(c.USER1))
      structure.number_of_stories = Number(c.USER1)
  }
  const hasStructure = Object.values(structure).some(Boolean)
  if (hasStructure)
    await emit(
      'structure',
      'structure',
      structure,
      'parcel',
      ...(house ? ['dwelling'] : business ? ['commercial'] : []),
    )
  const counts = {}
  let seq = 0
  async function layout(type, area, source, exterior = false, level = null) {
    const key = 'layout_' + ++seq
    counts[type] = (counts[type] || 0) + 1
    const room = {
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
    Object.assign(room, {
      space_type: type,
      space_type_index: String(counts[type]),
      size_square_feet: area,
      is_exterior: exterior,
      is_finished: !exterior,
      floor_level: level,
    })
    await emit('layout', key, room, source)
    if (house && hasStructure)
      await link('layout_has_structure', key, 'structure')
  }
  for (const d of houses) {
    // Counted habitable rooms and above-grade living area. No finish assumption for basements or garages.
    if (d.SFLA > 0) await layout('Living Area', d.SFLA, 'dwelling')
    for (const [n, type] of [
      [d.RMBED, 'Bedroom'],
      [d.FIXBATH, 'Full Bathroom'],
      [d.FIXHALF, 'Half Bathroom / Powder Room'],
    ]) {
      if (n != null && (!Number.isInteger(n) || n < 0 || n > 100))
        throw Error('Invalid room count')
      for (let i = 0; i < n; i++) await layout(type, null, 'dwelling')
    }
  }
  for (const a of data.addition) {
    const levels = [
      a.LOWER_DESC,
      a.FIRST_DESC,
      a.SECOND_DESC,
      a.THIRD_DESC,
    ].map(clean)
    if (
      levels.filter(Boolean).length !== 1 ||
      a.AREA <= 0 ||
      (a.PCTCOMP != null && a.PCTCOMP !== 100)
    )
      continue
    const index = levels.findIndex(Boolean)
    const type = {
      'WOOD DECK': 'Deck',
      PATIO: 'Patio',
      'OPEN PORCH OR PORTICO': 'Open Porch',
      'SCREENED PORCH': 'Screened Porch',
    }[levels[index]]
    if (type)
      await layout(
        type,
        a.AREA,
        'addition',
        true,
        [null, '1st Floor', '2nd Floor', '3rd Floor'][index],
      )
  }
  const deeds = new Set()
  for (const [i, s] of data.sales
    .sort((a, b) => b.SALEDT - a.SALEDT || a.OBJECTID - b.OBJECTID)
    .entries()) {
    if (!Number.isSafeInteger(s.SALEDT) || s.SALEDT % 86400000 !== 0)
      throw Error('Invalid transfer date')
    const date = new Date(s.SALEDT).toISOString().slice(0, 10)
    if (
      date <= '1900-01-01' ||
      date === '1970-01-01' ||
      Number(date.slice(0, 4)) > s.TAXYR
    )
      throw invalidSourceRecord;
    const sale = { ownership_transfer_date: date }
    const note = clean(s.SALEVAL_DESC)
    if (
      /ER+ONEOUS TRANSFER/.test(note) ||
      (s.PRICE != null &&
        (!Number.isSafeInteger(s.PRICE) ||
          s.PRICE < 0 ||
          (s.PRICE > 0 && note.includes('NO CONSIDERATION'))))
    )
      throw invalidSourceRecord;
    if (
      s.PRICE > 0 &&
      !/MULTI|BULK|PORTFOLIO|MORE THAN|INVALID|PARTIAL INTEREST|TWO OR MORE/.test(
        note,
      )
    )
      sale.purchase_price_amount = s.PRICE
    if (note === 'TRANSFER TO/FROM RELOCATION COMPANY')
      sale.sale_type = 'RelocationSale'
    const ref = [s.BOOK?.trim(), s.PAGE?.trim()]
    if (ref.every(Boolean)) {
      const k = ref.join('/')
      if (deeds.has(k)) throw Error('Repeated deed reference')
      deeds.add(k)
    }
    const key = i ? 'sales_history_' + (i + 1) : 'sales_history'
    await emit('sales_history', key, sale, 'sales')
    if (ref.some(Boolean)) {
      const deed = {}
      if (ref[0]) deed.book = ref[0]
      if (ref[1]) deed.page = ref[1]
      const dk = 'deed_' + (i + 1)
      await emit('deed', dk, deed, 'sales')
      await link('sales_history_has_deed', key, dk)
    }
  }

  if (data.assessment.length) {
    const [a] = data.assessment
    if (!Number.isInteger(a.TAXYR) || ![l.TAXYR, l.TAXYR - 1].includes(a.TAXYR))
      throw Error('Unrelated assessment year')
    for (const prefix of ['APR', 'PRI']) {
      const [land, building, total] = ['LAND', 'BLDG', 'TOT'].map(
        (s) => a[prefix + s],
      )
      if (
        prefix === 'PRI' &&
        [land, building, total].every((v) => v == null || v === 0)
      )
        continue
      if (
        !Number.isSafeInteger(total) ||
        total <= 0 ||
        [land, building].some(
          (v) => v != null && (!Number.isSafeInteger(v) || v < 0 || v > total),
        ) ||
        (land != null && building != null && land + building !== total)
      )
        throw Error('Missing or inconsistent DTA valuation')
      const tax = {
        tax_year: a.TAXYR - (prefix === 'PRI' ? 1 : 0),
        property_building_amount: building ?? null,
        property_assessed_value_amount: total,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      }
      if (land != null) tax.property_land_amount = land
      await emit('tax', 'tax_' + tax.tax_year, tax, 'assessment')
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
