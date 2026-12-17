import { load } from 'cheerio'

const text = (node) => node.text().replace(/\s+/g, ' ').trim()

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = load(await readCapture('appraiser'))
  const field = (label) =>
    text(
      $('strong:contains("' + label + '")')
        .first()
        .parent()
        .next(),
    )
  const request = input.captures.captures.find((c) => c.name === 'appraiser').request
  const id = field('Parcel ID:')
  if (
    !/^\d{4}[A-Z0-9]{8}$/.test(id) ||
    field('Alternate Key:') !== request.multiValueQueryString.altkey[0]
  )
    throw Error('Invalid VCPA report identity')
  const link = (type, from, to) =>
    writeRelationship({
      type,
      name: 'relationship_' + from + '_' + to,
      from,
      to,
    })
  await writeJson('source_http_request', request)
  if (input.capture_documents) {
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.appraiser,
    )
  }
  async function entity(type, name, data) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  const use = field('Property Use:').slice(0, 2)
  const count = field('Building Count:')
  const legal = text(
    $('#section-description strong:contains("Legal Description")').first().parent(),
  ).replace(/^Legal Description\s*/, '')
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: ['04', '05'].includes(use)
      ? 'Unit'
      : use === '02' && count === '1'
        ? 'ManufacturedHome'
        : Number(count) > 0
          ? 'Building'
          : 'LandParcel',
  }
  if (['01', '02', '03', '04', '05', '08'].includes(use))
    property.property_usage_type = 'Residential'
  const units = field('Living Units:')
  if (/^[1-9]\d*$/.test(units)) property.number_of_units = Number(units)
  // VCPA repeats each residential building in a separate mobile section.
  const cards = $('#section-land > .nomobile h5')
    .filter((_, h) => /^Card \(Bldg\) #:\s*\d+$/.test(text($(h))))
    .toArray()
  const familyCounts = cards.map((h) => {
    const label = $(h).next().find('strong:contains("Description:")').first()
    return Number(text(label.parent().next()).match(/^R([1-4])\s*-/)?.[1])
  })
  if (
    !property.number_of_units &&
    cards.length === Number(count) &&
    cards.length &&
    familyCounts.every(Number.isInteger)
  ) {
    property.number_of_units = familyCounts.reduce((sum, n) => sum + n, 0)
  }
  if (Number(count) > 0) property.build_status = 'Improved'
  if (use === '08') {
    property.structure_form =
      count === '1' && familyCounts[0] === 3
        ? 'Triplex'
        : count === '1' && familyCounts[0] === 2
          ? 'Duplex'
          : 'MultiFamilyLessThan10'
  }
  const year = field('Year Built:') || field('Built / Effective Year:').split('/')[0].trim()
  if (count === '1' && /^[12]\d{3}$/.test(year))
    property.property_structure_built_year = Number(year)
  const subdivision = field('Subdivision Name:')
  if (subdivision) property.subdivision = subdivision
  await entity('property', 'property', property)

  const situs = field('Physical Address:').toUpperCase()
  const parts = situs.match(/^([^,]+),\s*([A-Z '-]+?)\s+(?:FL\s+)?(\d{5})(?:-(\d{4}))?$/)
  if (!parts) throw Error('Missing or ambiguous VCPA physical address')
  const street = parts[1].replace(/\s+(?:#|APT\s+|UNIT\s+)(\S+)$/, '')
  const tokens = street.split(/\s+/)
  const number = /^\d+[A-Z-]*$/.test(tokens[0]) ? tokens.shift() : null
  const direction = /^(?:[NS][EW]?|[EW])$/
  const pre = direction.test(tokens[0]) && tokens.length > 1 ? tokens.shift() : null
  const post = direction.test(tokens[tokens.length - 1]) && tokens.length > 1 ? tokens.pop() : null
  const suffix =
    tokens.length > 1 &&
    /^(ST|DR|CT|CIR|LN|AVE|BLVD|PKWY|HWY|RD|PL|WAY|TER|TRL|LOOP|RUN|CV|SQ|PT|PATH)$/.test(
      tokens[tokens.length - 1],
    )
      ? tokens.pop()
      : null
  if (!tokens.length || tokens.some((t) => direction.test(t)))
    throw Error('Ambiguous VCPA street name')
  await entity('normalized_address', 'normalized_address', {
    street_number: number,
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix && suffix[0] + suffix.slice(1).toLowerCase(),
    city_name: parts[2],
    postal_code: parts[3],
    plus_four_postal_code: parts[4] || null,
    state_code: 'FL',
    county_name: 'Volusia',
    country_code: 'US',
    unit_identifier: parts[1].match(/\s+(?:#|APT\s+|UNIT\s+)(\S+)$/)?.[1] || null,
    route_number: null,
  })
  await link('property_has_address', 'property', 'normalized_address')
  const [township, range, section] = field('Township-Range-Section:').split(/\s*-\s*/)
  const [, block, lotId] = field('Subdivision-Block-Lot:').split(/\s*-\s*/)
  if (!township || !range || !section) throw Error('Missing VCPA township, range or section')
  const lat = $('#ycoord').attr('value')
  const lon = $('#xcoord').attr('value')
  const point =
    lat &&
    lon &&
    Math.abs(Number(lat)) <= 90 &&
    Math.abs(Number(lon)) <= 180 &&
    (Number(lat) || Number(lon))
      ? { latitude: Number(lat), longitude: Number(lon) }
      : null
  await entity('location', 'location', {
    ...point,
    township,
    range,
    section,
    block: block || null,
    lot: lotId || null,
  })
  await link('property_has_location', 'property', 'location')
  await entity('file', 'file', {
    name: 'Volusia County Property Appraiser report ' + id,
    original_url: request.url + '/?altkey=' + field('Alternate Key:') + '&report=appraiser',
  })
  await entity('parcel', 'parcel', { parcel_identifier: id })
  await link('property_has_file', 'property', 'file')
  await link('property_has_parcel', 'property', 'parcel')
  if (point) {
    await entity('geometry', 'geometry', point)
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }

  const cells = (row) =>
    $(row)
      .children('div,td')
      .toArray()
      .map((c) => text($(c)))
  function positive(raw) {
    const value = String(raw ?? '').replace(/,/g, '')
    return /^\d+(?:\.0+)?$/.test(value) && Number(value) > 0 ? Number(value) : null
  }
  const yearOf = (value) => (/^[12]\d{3}$/.test(value) ? Number(value) : null)
  const desktop = $('#section-land > .nomobile')
  function sectionRows(title) {
    return desktop
      .filter((_, el) => text($(el).find('h5').first()) === title)
      .children('.row')
      .toArray()
      .filter((row) => !$(row).find('strong').length)
      .map(cells)
  }
  const land = sectionRows('Land Data').filter((row) => row.length === 11)
  const other = sectionRows('Miscellaneous Improvement(s)').filter((row) => row.length === 7)
  const lot = emptyLot()
  if (land.length === 1) {
    const [, useLabel, , , , acres, area, frontage, depth] = land[0]
    if (/\bOCEAN VIEW\b/i.test(useLabel)) lot.view = 'OceanView'
    // Lexicon length runs along the street and width is the front-to-back dimension.
    lot.lot_length_feet = positive(frontage)
    lot.lot_width_feet = positive(depth)
    lot.lot_area_sqft = positive(area)
    if (/^\d*\.?\d+$/.test(acres) && Number(acres) > 0) lot.lot_size_acre = Number(acres)
  }
  const paving = other.filter((row) => /^PVC-PAVING CONCRETE$/.test(row[1]))
  if (paving.length) {
    lot.paving_type = 'Concrete'
    if (paving.every((row) => positive(row[3]) && row[4] === '1'))
      lot.paving_area_sqft = paving.reduce((sum, row) => sum + positive(row[3]), 0)
  }
  if (Object.values(lot).some(Boolean)) {
    await entity('lot', 'lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }

  let layoutIndex = 0
  async function layout(
    space_type,
    building_number,
    is_finished,
    is_exterior,
    details = {},
    parent = null,
  ) {
    const name = 'layout_' + ++layoutIndex
    await entity('layout', name, {
      ...emptyLayout(),
      space_type,
      space_type_index: String(layoutIndex),
      building_number,
      is_finished,
      is_exterior,
      ...details,
    })
    await link('property_has_layout', 'property', name)
    if (parent) await link('layout_has_layout', parent, name)
    return name
  }
  async function materials(building, number, structure, utility) {
    const name = 'structure_' + number
    await entity('structure', name, {
      ...emptyStructure(),
      number_of_buildings: positive(count),
      ...structure,
    })
    await link('layout_has_structure', building, name)
    if (count === '1') await link('property_has_structure', 'property', name)
    if (utility && Object.values(utility).some(Boolean)) {
      const utilities = 'utility_' + number
      await entity('utility', utilities, { ...emptyUtility(), ...utility })
      await link('layout_has_utility', building, utilities)
      if (count === '1') await link('property_has_utility', 'property', utilities)
    }
  }
  if (Number(count) > 1) {
    await entity('structure', 'structure', {
      ...emptyStructure(),
      number_of_buildings: Number(count),
    })
    await link('property_has_structure', 'property', 'structure')
  }
  for (const h of cards) {
    const card = $(h).parent()
    const number = positive(text($(h)).split(':').pop().trim())
    const values = new Map()
    $(h)
      .next()
      .find('.parcel-content')
      .each((_, row) => {
        const [label, value] = cells(row)
        values.set(label, value)
      })
    const get = (key) => values.get(key + ':') || ''
    const parts = card
      .children('.row.rounded')
      .toArray()
      .map(cells)
      .filter((row) => row.length === 3)
    const total = parts.find(([desc]) => desc === 'Total Building Area')
    const living = positive(get('Total SFLA'))
    const floor = get('Floor Type')
    // Gross area includes open additions. Keep it separate from the reported living area.
    const building = await layout('Building', number, true, false, {
      built_year: yearOf(get('Year Built')),
      livable_area_sq_ft: living,
      size_square_feet: positive(total?.[1]),
      flooring_material_type: /WOOD/.test(floor) ? 'Wood' : /CARPET/.test(floor) ? 'Carpet' : null,
    })
    const stories = get('# Stories')
    const wall = get('Exterior Wall')
    const foundation = get('Foundation')
    const roof = get('Roof Cover')
    const sumAreas = (pattern) =>
      parts.reduce((sum, [desc, area]) => sum + (pattern.test(desc) ? positive(area) || 0 : 0), 0)
    const base = sumAreas(/^(MAIN BUILDING|Base Area)$/)
    const upper = sumAreas(/^Upper Story, Finished$/)
    const reconciled = base + upper + sumAreas(/^Apartment$/) === living
    await materials(
      building,
      number,
      {
        number_of_stories: /^\d+(?:\.\d+)?$/.test(stories) ? Number(stories) : null,
        architectural_style_type: /\bRANCH\b/.test(get('Style')) ? 'Ranch' : null,
        primary_framing_material: /WOOD FRAME/.test(wall)
          ? 'Wood Frame'
          : /CINDER BLOCK|CONCRETE BLOCK/.test(wall)
            ? 'Concrete Block'
            : null,
        exterior_wall_material_primary: /STUCCO/.test(wall)
          ? 'Stucco'
          : /CINDER BLOCK|CONCRETE BLOCK/.test(wall)
            ? 'Concrete Block'
            : /ALUMINUM SIDING/.test(wall)
              ? 'Metal Siding'
              : null,
        interior_wall_surface_material_primary: /PLASTER/.test(get('Wall Type'))
          ? 'Plaster'
          : /DRYWALL/.test(get('Wall Type'))
            ? 'Drywall'
            : null,
        foundation_type: /CONCRETE SLAB/.test(foundation) ? 'Slab on Grade' : null,
        foundation_material: /CONCRETE BLOCK/.test(foundation) ? 'Concrete Block' : null,
        roof_design_type:
          { GABLE: 'Gable', HIP: 'Hip', FLAT: 'Flat' }[get('Roof Type').split(' - ')[1]] ?? null,
        roof_material_type: /SHINGLE/.test(roof) ? 'Shingle' : /TILE/.test(roof) ? 'Tile' : null,
        flooring_material_primary: /CARPET/.test(floor) ? 'Carpet' : null,
        ...(reconciled && base && { finished_base_area: base }),
        ...(upper && { finished_upper_story_area: upper }),
      },
      {
        heating_system_type: /FORCED DUCTED/.test(get('Heat Method')) ? 'Central' : null,
        heating_fuel_type: /ELECTRICITY/.test(get('Heat Source'))
          ? 'Electric'
          : /\bOIL\b/.test(get('Heat Source'))
            ? 'Oil'
            : null,
      },
    )
    for (let i = 0; i < positive(get('# Bedrooms')); i++)
      await layout('Bedroom', number, true, false, {}, building)
    for (let fixtures = 2; fixtures <= 7; fixtures++) {
      const baths = positive(get(fixtures + ' Fixture Baths'))
      for (let i = 0; i < baths; i++)
        await layout(
          fixtures === 2 ? 'Half Bathroom / Powder Room' : 'Full Bathroom',
          number,
          true,
          false,
          {},
          building,
        )
    }
    // Only treat base areas as finished living space when their square footage
    // reconciles to SFLA. The garage entries here are additions to the building.
    const spaces = {
      'MAIN BUILDING': 'Living Area',
      'Base Area': 'Living Area',
      Apartment: 'Living Area',
      'Upper Story, Finished': 'Floor',
      'Porch, Open Finished': 'Open Porch',
      'Porch, Open Unfinished': 'Open Porch',
      'Porch, Screened Finished': 'Screened Porch',
      'Porch, Screen Unfinished': 'Screened Porch',
      'Finished Garage': 'Attached Garage',
      'Unfinished Garage': 'Attached Garage',
      Patio: 'Patio',
      'Wood Deck': 'Deck',
    }
    for (const [desc, area, built] of parts) {
      // VCPA does not specify whether a utility area is a room or a closet.
      const utilityArea = /^(?:Finished|Unfinished) Utility$/.test(desc)
      const type = utilityArea ? null : spaces[desc]
      if ((!type && !utilityArea) || (type === 'Living Area' && !reconciled)) continue
      await layout(
        type,
        number,
        !/unfinished/i.test(desc),
        /Porch|Deck|Patio/.test(desc),
        {
          size_square_feet: positive(area),
          built_year: yearOf(built),
          ...(desc === 'Wood Deck' && { flooring_material_type: 'Wood' }),
          ...(type === 'Floor' && stories === '1.5' && { story_type: 'Half Story' }),
        },
        building,
      )
    }
  }

  for (const h of $('#commercial > h5').toArray()) {
    const number = positive(text($(h)).match(/#\s*(\d+)/)?.[1])
    const data = $(h).next()
    const value = (label) =>
      text(
        data
          .find('strong:contains("' + label + '")')
          .first()
          .parent()
          .next(),
      )
    const [area] = value('Total / Business Area').split(/\s*\/\s*/)
    const sections = data
      .next()
      .find('tr')
      .toArray()
      .map(cells)
      .filter((row) => row.length === 8)
    const building = await layout('Building', number, true, false, {
      built_year: yearOf(value('Built / Effective Year:').split('/')[0].trim()),
      size_square_feet: positive(area),
    })
    const floors = sections.map((row) => positive(row[1].split('-').pop().trim()))
    await materials(building, number, {
      number_of_stories: floors.length && floors.every(Boolean) ? Math.max(...floors) : null,
      primary_framing_material: /CONCRETE\/MASONRY/.test(value('Structure Code:'))
        ? 'Masonry'
        : null,
    })
    for (const [, , desc, , , size, , built] of sections) {
      const type = /\bAPARTMENT\b/.test(desc)
        ? 'Living Area'
        : /\bPATIO\b/.test(desc)
          ? 'Patio'
          : null
      if (type)
        await layout(
          type,
          number,
          true,
          type === 'Patio',
          { size_square_feet: positive(size), built_year: yearOf(built) },
          building,
        )
    }
  }
  for (const [, desc, built, area, units] of other) {
    const code = desc.split('-')[0]
    const type = { RSP: 'Pool Area', PTO: 'Patio', JZZ: 'Hot Tub / Spa Area', DEC: 'Deck' }[code]
    if (!type || units !== '1') continue
    await layout(type, null, true, true, {
      built_year: yearOf(built),
      size_square_feet: code === 'JZZ' ? null : positive(area),
      ...(code === 'DEC' && { flooring_material_type: 'Wood' }),
      ...(code === 'PTO' && /CONCRETE/.test(desc) && { flooring_material_type: 'Concrete' }),
    })
  }

  // Only the County group supports sale-to-deed relationships.
  const transfers = $('#section-sales .nomobile > .row.rounded:not(.parcel-title)').toArray()
  for (const [i, row] of transfers.entries()) {
    const [reference, instrument, when, kind, , , price] = cells(row)
    const date = when?.match(/^(\d\d)\/(\d\d)\/(\d{4})$/)
    const amount = price?.replace(/[$,]/g, '')
    if (!date) continue
    const sale = 'sales_history_' + i
    await entity('sales_history', sale, {
      ownership_transfer_date: date[3] + '-' + date[1] + '-' + date[2],
      ...(/^\d+(?:\.\d+)?$/.test(amount) && { purchase_price_amount: Number(amount) }),
    })
    await link('property_has_sales_history', 'property', sale)
    const refs = reference.match(/^(\d+)\s*\/\s*(\d+)$/)
    const deedType = {
      WD: 'Warranty Deed',
      QC: 'Quitclaim Deed',
      TR: "Trustee's Deed",
      PR1: 'Personal Representative Deed',
    }[kind.split('-')[0]]
    const deed = {
      ...(refs && { book: refs[1], page: refs[2] }),
      ...(instrument && { instrument_number: instrument }),
      ...(deedType && { deed_type: deedType }),
    }
    if (Object.keys(deed).length) {
      const name = 'deed_' + i
      await entity('deed', name, deed)
      await link('deed_has_file', name, 'file')
      await link('sales_history_has_deed', sale, name)
    }
  }
}

function emptyStructure() {
  return {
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
}

function emptyLayout() {
  return {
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
}

function emptyLot() {
  return {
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
}

function emptyUtility() {
  return {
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
}
