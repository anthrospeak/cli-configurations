import { load } from 'cheerio'

const text = (node) => node.text().replace(/\s+/g, ' ').trim()

function appraiserReport($, input) {
  const captures = input.captures.captures.filter((c) => c.name === 'appraiser')
  const request = captures[0]?.request
  const query = request?.multiValueQueryString
  const value = (label) => $('strong').filter((_, el) => text($(el)) === label)
  function field(label) {
    const match = value(label)
    if (match.length > 1) throw Error('Conflicting VCPA labels for ' + label)
    return text(match.parent().next())
  }
  const id = field('Parcel ID:')
  const key = field('Alternate Key:')
  if (
    captures.length !== 1 ||
    request?.method !== 'GET' ||
    request.url !== 'https://vcpa.vcgov.org/parcel/export' ||
    query?.report?.length !== 1 ||
    query.report[0] !== 'appraiser' ||
    query.altkey?.length !== 1 ||
    query.altkey[0] !== key ||
    $('input[id="altkey"]').length !== 1 ||
    $('input[id="altkey"]').attr('value') !== key ||
    !/^\d{7}$/.test(key) ||
    !/^\d{4}[A-Z0-9]{8}$/.test(id) ||
    /^0+$/.test(id)
  )
    throw Error('Invalid VCPA report identity')

  const selected = input.captures.request_identifier
  if (selected != null && ![id, key].includes(selected.trim().toUpperCase().replace(/-/g, '')))
    throw Error('Requested parcel does not match VCPA report')
  const useLabel = field('Property Use:')
  const use = useLabel.match(/^(\d{2})\d{2}\s*-/)?.[1]
  if ($('[id="section-description"]').length > 1) throw Error('Ambiguous VCPA property description')
  const legal = text(
    $('#section-description strong')
      .filter((_, el) => text($(el)) === 'Legal Description')
      .parent(),
  ).replace(/^Legal Description\s*/, '')
  const situsCell = value('Physical Address:').parent().next()
  if (situsCell.find('br').length) throw Error('Ambiguous VCPA situs')
  const situs = field('Physical Address:').toUpperCase()
  const parts = situs.match(
    /^([1-9]\d*[A-Z]?)\s+([^,]+),\s*([A-Z][A-Z .'-]*?)\s+(?:FL\s+)?(\d{5})(?:-(\d{4}))?$/,
  )
  if (
    !parts ||
    parts[4] === '00000' ||
    !/[A-Z]{2}/.test(parts[3]) ||
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNNAMED|TBD|VACANT|NONE|NULL|NO ADDRESS|NOT ASSIGNED|P\.?O\.? BOX)\b/.test(
      situs,
    )
  )
    throw Error('Missing or ambiguous VCPA physical address')
  const unitMatch = parts[2].match(
    /\s+(?:#\s*|(?:APT|UNIT|STE|SUITE)\.?\s+#?\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/,
  )
  const unit = unitMatch?.[1] ?? null
  if (unit && /^(?:0+|NA|TBD|NONE|UNKNOWN)$/.test(unit)) throw Error('Unsupported VCPA unit')
  const street = unitMatch ? parts[2].slice(0, unitMatch.index) : parts[2]
  if (!/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || /\b(?:UNIT|APT|SUITE|STE|BLDG)\b/.test(street))
    throw Error('Ambiguous VCPA street or unit')
  if (use === '04' || use === '05' || /\b(?:CONDO(?:MINIUM)?|CO-?OP)\b/i.test(useLabel)) {
    const legalUnit = legal
      .toUpperCase()
      .match(
        /^(?:\d{1,2}-\d{1,2}-\d{1,2}\s+)?(?:UNIT|APARTMENT|APT)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/,
      )?.[1]
    if (!unit || (legalUnit && unit !== legalUnit)) throw Error('Missing or conflicting VCPA unit')
  }
  const tokens = street.split(/\s+/)
  const direction = /^(?:[NS][EW]?|[EW])$/
  const pre = direction.test(tokens[0]) && tokens.length > 1 ? tokens.shift() : null
  const post = direction.test(tokens[tokens.length - 1]) && tokens.length > 1 ? tokens.pop() : null
  const suffix =
    /^(ST|DR|CT|CIR|LN|AVE|BLVD|PKWY|HWY|RD|PL|WAY|TER|TRL|LOOP|RUN|CV|SQ|PT|PATH)$/.test(
      tokens[tokens.length - 1],
    )
      ? tokens.pop()
      : null
  if (/\b(?:ST|DR|CT|CIR|LN|AVE|BLVD|PKWY|RD|PL|WAY|TER|TRL)\s+\d+[A-Z]*$/.test(street))
    throw Error('Unlabeled second address or unit')
  if (!/[A-Z]/.test(tokens.join(' ')) || tokens.some((t) => direction.test(t)))
    throw Error('Ambiguous VCPA street name')
  const address = {
    street_number: parts[1],
    street_name: tokens.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix && suffix[0] + suffix.slice(1).toLowerCase(),
    city_name: parts[3],
    postal_code: parts[4],
    plus_four_postal_code: parts[5] || null,
    state_code: 'FL',
    county_name: 'Volusia',
    country_code: 'US',
    unit_identifier: unit,
    route_number: null,
  }
  return { id, request, field, address, use, legal }
}

function date(raw) {
  const m = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
  if (!m || m[3] === '0000') throw Error('Missing or malformed source date')
  const iso = m[3] + '-' + m[1] + '-' + m[2]
  const parsed = new Date(iso + 'T00:00:00Z')
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso)
    throw Error('Invalid calendar date')
  return iso
}

function transfers($) {
  const table = $('#section-sales > .nomobile')
  const headers = table
    .children('.row')
    .children('div')
    .children('strong')
    .toArray()
    .map((el) => text($(el)))
  if (
    table.length !== 1 ||
    text(table.find('h5')) !== 'Sales History' ||
    headers.join('|') !==
      'Book/Page|Instrument No.|Sale Date|Deed Type|Qualified/Unqualified|Vacant/Improved|Sale Price'
  )
    throw Error('Unexpected VCPA sales table')
  const result = []
  for (const row of table.children('.row.rounded:not(.parcel-title)').toArray()) {
    const cells = $(row).children('div')
    if (cells.length !== 7) throw Error('Unexpected VCPA sale columns')
    const [reference, instrument, when, kind, , , price] = cells.toArray().map((el) => text($(el)))
    // The history also includes non-conveyances such as death certificates.
    if (!/^[A-Z0-9]+-[A-Z '-]*DEED$|^CT-CERTIFICATE OF TITLE$|^PR1-PERSONAL REP$/.test(kind))
      continue
    const refs = reference.match(/^(\d+)\s*\/\s*(\d+)$/)
    const href = cells.eq(1).find('a').attr('href')?.trim()
    const target = href?.match(/[?&]i=(\d+)(?:&|$)/)?.[1]
    if (
      (!refs && !instrument) ||
      (instrument && !/^\d{10}$/.test(instrument)) ||
      (instrument && href && target !== instrument)
    )
      throw Error('Unverified VCPA transfer reference')
    const sale = { ownership_transfer_date: date(when) }
    if (price && price !== '-' && kind !== 'CT-CERTIFICATE OF TITLE') {
      if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(price))
        throw Error('Invalid VCPA sale price')
      sale.purchase_price_amount = Number(price.replace(/[$,]/g, ''))
    }
    result.push({ refs, instrument, kind, sale })
  }
  return result
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = load(await readCapture('appraiser'))
  const { id, request, field, address, use, legal } = appraiserReport($, input)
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
  const count = field('Building Count:')
  if (!/^(?:0|[1-9]\d*)$/.test(count)) throw Error('Missing or invalid VCPA building count')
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
    return {
      'R1 - Single Family': 1,
      'R2 - Two Family': 2,
      'R3 - Three Family': 3,
      'R4 - Four Family': 4,
    }[text(label.parent().next())]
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
  if (use === '08' && count === '1' && property.number_of_units > 1) {
    property.structure_form =
      { 2: 'Duplex', 3: 'Triplex', 4: 'Quadplex' }[property.number_of_units] ?? 'MultiFamily5Plus'
  }
  if (count === '1') {
    const labels = $('#section-land > .nomobile, #commercial')
      .find('strong')
      .filter((_, el) => ['Year Built:', 'Built / Effective Year:'].includes(text($(el))))
    const year = text(labels.parent().next()).split('/')[0].trim()
    if (labels.length === 1 && /^[12]\d{3}$/.test(year))
      property.property_structure_built_year = Number(year)
  }
  const subdivision = field('Subdivision Name:')
  if (subdivision) property.subdivision = subdivision
  await entity('property', 'property', property)

  await entity('normalized_address', 'normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  const [township, range, section] = field('Township-Range-Section:').split(/\s*-\s*/)
  const [, block, lotId] = field('Subdivision-Block-Lot:').split(/\s*-\s*/)
  if (![township, range, section].every((part) => /^\d{1,2}$/.test(part)))
    throw Error('Missing VCPA township, range or section')
  const lat = $('#ycoord').attr('value')
  const lon = $('#xcoord').attr('value')
  const point =
    lat &&
    lon &&
    Math.abs(Number(lat)) <= 90 &&
    Math.abs(Number(lon)) <= 180 &&
    Number(lat) > 0 &&
    Number(lon) < 0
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
    if (building) await link('layout_has_structure', building, name)
    if (count === '1') await link('property_has_structure', 'property', name)
    if (utility && Object.values(utility).some(Boolean)) {
      const utilities = 'utility_' + number
      await entity('utility', utilities, { ...emptyUtility(), ...utility })
      if (building) await link('layout_has_utility', building, utilities)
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
    if (!number) throw Error('Missing residential building number')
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
    const living = positive(get('Total SFLA'))
    const floor = get('Floor Type')
    // Only the living area supports an interior finished layout. The gross footprint
    // can include porches, garages and other unconditioned additions.
    const building = living
      ? await layout('Living Area', number, true, false, {
          built_year: yearOf(get('Year Built')),
          livable_area_sq_ft: living,
          size_square_feet: living,
          flooring_material_type: /WOOD/.test(floor)
            ? 'Wood'
            : /CARPET/.test(floor)
              ? 'Carpet'
              : null,
        })
      : null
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
    // Fixture counts do not identify full or half baths. Bedroom counts do not
    // independently establish the mandatory per-room finish flags.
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
    }
    for (const [desc, area, built] of parts) {
      // VCPA does not specify whether a utility area is a room or a closet.
      const utilityArea = /^(?:Finished|Unfinished) Utility$/.test(desc)
      const type = utilityArea ? null : spaces[desc]
      if (
        (!type && !utilityArea) ||
        (type === 'Living Area' && (!reconciled || positive(area) === living))
      )
        continue
      await layout(
        type,
        number,
        !/unfinished/i.test(desc),
        /Porch/.test(desc),
        {
          size_square_feet: positive(area),
          built_year: yearOf(built),
          ...(type === 'Floor' && stories === '1.5' && { story_type: 'Half Story' }),
        },
        type === 'Living Area' || (type === 'Floor' && reconciled) ? building : null,
      )
    }
  }

  for (const h of $('#commercial > h5').toArray()) {
    const number = positive(text($(h)).match(/#\s*(\d+)/)?.[1])
    if (!number) throw Error('Missing commercial building number')
    const data = $(h).next()
    const value = (label) =>
      text(
        data
          .find('strong:contains("' + label + '")')
          .first()
          .parent()
          .next(),
      )
    const sections = data
      .next()
      .find('tr')
      .toArray()
      .map(cells)
      .filter((row) => row.length === 8)
    // Commercial gross area and miscellaneous improvements have no finish flag.
    const floors = sections.map((row) => positive(row[1].split('-').pop().trim()))
    await materials(null, number, {
      number_of_stories: floors.length && floors.every(Boolean) ? Math.max(...floors) : null,
      primary_framing_material: /CONCRETE\/MASONRY/.test(value('Structure Code:'))
        ? 'Masonry'
        : null,
    })
  }

  // Only the County group supports sale-to-deed relationships.
  if ($('#section-sales > .nomobile').length) {
    for (const [i, { sale: data, refs, instrument, kind }] of transfers($).entries()) {
      const sale = 'sales_history_' + i
      await entity('sales_history', sale, data)
      await link('property_has_sales_history', 'property', sale)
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
