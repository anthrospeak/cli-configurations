import { load } from 'cheerio'
const url = 'https://taxweb.iredellcountync.gov/PublicAccess/RealEstate.aspx'
const prefix = 'ctl00$contentplaceholderRealEstateSearch$usercontrolRealEstateSearch$'
const clean = (s) => s.trim().replace(/\s+/g, ' ')
const parcel = /^(?!0{10})\d{10}\.\d{3}$/

function check(search, detail, id) {
  const grid = search('table[id$="_gridviewSearchResults"]')
  const rows = grid.find('tr')
  const cells = rows.eq(1).find('td')
  const label = (k) => clean(detail('#tableSelectedParcel [id$="_' + k + '"]').text())
  if (
    grid.length !== 1 ||
    rows.length !== 2 ||
    cells.length !== 8 ||
    clean(rows.eq(0).find('th').eq(2).text()) !== 'Property Address' ||
    clean(cells.eq(0).text()) !== id ||
    label('LabelParcelNumber') !== id ||
    !label('labelAccountNumber') ||
    clean(cells.eq(3).text()) !== label('labelAccountNumber') ||
    clean(cells.eq(7).text()) !== label('labelLegalDescription') ||
    detail('form#aspnetForm').attr('action') !== './RealEstate.aspx?ParcelNumber=' + id
  )
    throw invalidSourceRecord;
  const site = clean(cells.eq(2).text()).toUpperCase()
  if (
    !/^[1-9]\d*[A-Z]? [A-Z0-9]/.test(site) ||
    /\b(?:UNKNOWN|NONE|NULL|UNNAMED|TBD|VACANT|UNASSIGNED|NO ADDRESS|UNAVAILABLE|NOT ASSIGNED)\b/.test(
      site,
    )
  )
    throw invalidSourceRecord;
  const buildings = detail('table[id$="_gridviewParcelBuilding"] tr').has('td')
  if (String(buildings.length) !== clean(cells.eq(1).text())) throw Error('Conflicting building counts')
  buildings.each((_, el) => {
    const row = detail(el).find('td')
    if (row.length !== 16 || clean(row.eq(8).text()).toUpperCase() !== site)
      throw invalidSourceRecord;
  })
  return site
}
function street(line) {
  const match = /^(.+?) (?:UNIT |STE |SUITE |APT |#\s*)([A-Z0-9-]+)$/.exec(line)
  const parts = (match ? match[1] : line).split(' ')
  const number = parts.shift()
  const dir = /^(N|S|E|W|NW|NE|SE|SW)$/
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^(?:ST|AVE|BLVD|CIR|CT|DR|LN|PKWY|PL|RD|TER|TRL|WAY|HWY|LOOP|PATH|PASS|WALK|CV|TRCE|GRV|PT|RUN|XING|RDG|GLN|MTN|SQ|EXT|ALY|PLZ)$/.test(
      suffix,
    ) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|PO BOX|P O BOX|LOT|AND)\b/.test(name) ||
    /\b(?:UNK|UNKNOWN|NULL|NONE|UNASSIGNED|UNNAMED|UNAVAILABLE|NO STREET|NO SITUS|NO ADDRESS|NOT ASSIGNED|TBD|TBA|NOT AVAILABLE|VACANT|NA|N\/A|PENDING)\b/.test(
      line,
    )
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Iredell',
    street_number: number,
    street_name: name,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: match?.[2] || null,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function number(text) {
  if (!text) return null
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) throw Error('Invalid assessment value')
  return Number(text.replace(/,/g, ''))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const get = (name) => captures.find((c) => c.name === name)?.request
  const query = get('search'),
    record = get('record'),
    ids = record?.multiValueQueryString?.ParcelNumber
  const id = ids?.[0]
  if (
    captures.length !== 2 ||
    record?.method !== 'GET' ||
    record.url !== url ||
    !Array.isArray(ids) ||
    ids.length !== 1 ||
    typeof id !== 'string' ||
    !parcel.test(id) ||
    Object.keys(record.multiValueQueryString).length !== 1 ||
    query?.method !== 'POST' ||
    query.url !== url ||
    query.multiValueQueryString ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const fields = query.body.split('&').map((x) => x.split('=').map(decodeURIComponent))
  const form = Object.fromEntries(fields)
  const values = ['MAP', 'BLK', 'PIN', 'CONDO'].map((k) => form[prefix + 'ctrlParcelNumber$txt' + k])
  if (
    fields.length !== 7 ||
    !form.__VIEWSTATE ||
    !form.__VIEWSTATEGENERATOR ||
    form[prefix + 'buttonSearch'] !== 'Search' ||
    values.join('/') !== [id.slice(0, 4), id.slice(4, 6), id.slice(6, 10), id.slice(11)].join('/')
  )
    throw invalidSourceRecord;
  const search = load(await readCapture('search')),
    $ = load(await readCapture('record'))
  const site = street(check(search, $, id))
  const label = (k) => clean($('#tableSelectedParcel [id$="_' + k + '"]').text())
  function table(key, headers) {
    const grid = $('table[id$="_gridviewParcel' + key + '"]')
    if (grid.length > 1 || grid.find('a[href*="Page$"]').length)
      throw Error('Ambiguous or incomplete ' + key)
    const rows = grid
      .find('tr')
      .toArray()
      .map((tr) =>
        $(tr)
          .find('th,td')
          .toArray()
          .map((cell) => clean($(cell).text())),
      )
    if (headers && rows.shift()?.join('|') !== headers)
      throw invalidSourceRecord;
    return rows
  }
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function emit(type, data, name = type, source = 'record') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
    return name
  }
  for (const { name, request } of captures) {
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  await emit('normalized_address', site, 'normalized_address', 'search')
  const legal = label('labelLegalDescription')
  const land = table('MarketLandData')
    .slice(2)
    .filter((r) => r[0] && !/^Total/.test(r[0]))
  const zones = [...new Set(land.map((r) => r[2]).filter(Boolean))]
  const buildings = table('Building').slice(1)
  const b = buildings.length === 1 ? buildings[0] : null
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: buildings.length ? 'Building' : 'LandParcel',
  }
  if (zones.length === 1) property.zoning = zones[0]
  if (land.length && land.every((r) => /^SFR\b/.test(r[0]))) property.property_usage_type = 'Residential'
  if (buildings.length || number(label('labelOutbuilding')) > 0) property.build_status = 'Improved'
  else if (label('labelBuilding') === '0' && label('labelOutbuilding') === '0')
    property.build_status = 'VacantLand'
  if (b) {
    if (/^(?:1[6-9]|20)\d\d$/.test(b[1])) property.property_structure_built_year = Number(b[1])
    if (/^(?:1[6-9]|20)\d\d$/.test(b[2])) property.property_effective_built_year = Number(b[2])
    if (number(b[5]) > 0) property.total_area = String(number(b[5]))
    if (number(b[3]) > 0) property.area_under_air = String(number(b[3]))
    if (/^01 - SINGLE FAMILY RESIDENTIAL$/.test(table('BldgUseModel')[1]?.[0]))
      property.property_usage_type = 'Residential'
  }
  // Use a plat description rather than the (sometimes broader) neighborhood label.
  const plat = /^(?:L|LOT )\d+[A-Z]? ([A-Z][A-Z '-]*?)(?= (?:PH\s*\d|SEC\s*\d|ADDN\b|#\d|PB\s*\d))/.exec(
    legal,
  )
  if (plat && /\bPB\s*\d/.test(legal)) property.subdivision = plat[1]
  await emit('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  const lot = /^(?:L|LOT )([0-9]+[A-Z]?)\b/.exec(legal)?.[1] || null
  const block = /\b(?:BLK |BLOCK )([A-Z0-9-]+)\b/.exec(legal)?.[1] || null
  await emit('location', { lot, block, township: null, section: null, range: null })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Iredell County real estate record ' + id,
    original_url: url + '?ParcelNumber=' + id,
  })
  await link('property_has_file', 'property', 'file')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const size = /^([\d,.]+) AC$/.exec(label('labelLandUnits'))
  if (
    (size && number(size[1]) > 0) ||
    table('OBXFData').some((x) => /PAVING/.test(x[2]) && number(x[5]) > 0)
  ) {
    const acres = size ? number(size[1]) : null
    const parcelLot = {
      lot_type: !acres
        ? null
        : acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
      ...(acres ? { lot_size_acre: acres } : {}),
      lot_area_sqft: acres ? Math.round(acres * 43560) : null,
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
    }
    const paving = table('OBXFData')
      .slice(1)
      .filter((x) => /PAVING/.test(x[2]))
    const materials = new Set(
      paving.map((x) => ({ CON: 'Concrete', ASP: 'Asphalt', BRK: 'Brick' })[x[2].split(' ')[0]]),
    )
    if (paving.length && paving.every((x) => number(x[5]) > 0)) {
      if (materials.size === 1 && !materials.has(undefined)) parcelLot.paving_type = [...materials][0]
      parcelLot.paving_area_sqft = paving.reduce((n, r) => n + number(r[5]), 0)
    }
    await emit('lot', parcelLot)
    await link('property_has_lot', 'property', 'lot')
  }
  // The owner grid has unsplit personal names in mixed order. Only identify explicit legal entities.
  const companies = new Set()
  for (const [name, second] of table('OwnersData').slice(1)) {
    if (second || !/^[A-Z0-9 .'-]+ (?:LP|LLC|INC|CORP|LTD)\.?$/i.test(name) || companies.has(name))
      continue
    companies.add(name)
    const company = await emit(
      'company',
      { name, sunbiz_document_number: null },
      'company_' + companies.size,
    )
    await link('company_has_property', company, 'property')
  }
  if (b) {
    const elements = table('BldgStructElmts').slice(1)
    const parts = table('BldgSubarea').slice(1)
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
    let rooms
    const materials = {}
    for (const [key, value, , share] of elements) {
      const desc = value.replace(/^\d+-/, '')
      if (key === 'Bedrooms/Bathrooms/Half-Bathrooms') {
        if (rooms || !/^\d{1,2}\/\d{1,2}\/\d{1,2}$/.test(desc)) throw Error('Invalid room schedule')
        rooms = desc.split('/').map(Number)
      }
      if (
        key === 'Roofing Structure' &&
        ['Gable', 'Hip', 'Flat', 'Gambrel', 'Mansard', 'Shed'].includes(desc)
      )
        structure.roof_design_type = desc
      if (key === 'Roofing Cover' && /^(?:Composite SHG|Composition Shingle)/.test(desc))
        structure.roof_material_type = 'Composition'
      if (key === 'Sub Floor System' && desc === 'Plywood') structure.subfloor_material = 'Plywood'
      if (key === 'Air Conditioning Type' && desc === 'Central')
        utility.cooling_system_type = 'CentralAir'
      if (key === 'Heating Fuel' && ['Electric', 'Oil', 'Propane', 'Wood'].includes(desc))
        utility.heating_fuel_type = desc
      if (key === 'Heating Fuel' && desc === 'Gas') utility.heating_system_type = 'Gas'
      if (key === 'Heating Fuel' && desc === 'Natural Gas') utility.heating_fuel_type = 'NaturalGas'
      if (key === 'Heating Type' && /^Heat Pump(?:\/Geothermal)?$/.test(desc))
        utility.heating_system_type = 'HeatPump'
      const prop = {
        'Exterior Walls': 'exterior_wall_material',
        'Interior Floor Cover': 'flooring_material',
        'Interior Wall Construction': 'interior_wall_surface_material',
      }[key]
      if (prop) {
        const material = {
          'Face Brick': 'Brick',
          'Drywall/Sheetrock': 'Drywall',
          Carpet: 'Carpet',
          'Vinyl Siding': 'Vinyl Siding',
          'Concrete Block': 'Concrete Block',
          'Wood Siding': 'Wood Siding',
          Plaster: 'Plaster',
        }[desc]
        ;(materials[prop] ??= []).push({ material, share: number(share) })
      }
    }
    for (const [key, items] of Object.entries(materials)) {
      items.sort((a, b) => b.share - a.share)
      if (items[0].material) structure[key + '_primary'] = items[0].material
      if (key === 'flooring_material' && items[1]?.material)
        structure.flooring_material_secondary = items[1].material
    }
    for (const [code, , size] of parts) {
      const key = {
        BAS: 'finished_base_area',
        UBM: 'unfinished_basement_area',
        FBM: 'finished_basement_area',
        FUS: 'finished_upper_story_area',
        UUS: 'unfinished_upper_story_area',
      }[code]
      if (key && number(size) > 0) structure[key] = (structure[key] || 0) + number(size)
    }
    // The assessor separates detached garages and storage buildings from the main building grid.
    const extras = table('OBXFData').slice(1)
    if (extras.every((x) => /PAVING|^GARAGE - Detached$|^STORAGE - Det$/.test(x[2])))
      structure.number_of_buildings =
        buildings.length +
        extras.filter((x) => /^(?:GARAGE - Detached|STORAGE - Det)$/.test(x[2])).length
    const hasStructure = Object.values(structure).some((v) => v != null)
    if (hasStructure) {
      await emit('structure', structure)
      await link('property_has_structure', 'property', 'structure')
    }
    if (Object.values(utility).some((v) => v != null)) {
      await emit('utility', utility)
      await link('property_has_utility', 'property', 'utility')
    }
    let seq = 0
    const counts = {}
    async function space(type, is_finished, is_exterior, data = {}) {
      counts[type] = (counts[type] || 0) + 1
      const layout = {
        ...{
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
        },
        space_type: type,
        space_type_index: String(counts[type]),
        is_finished,
        is_exterior,
        ...data,
      }
      const key = await emit('layout', layout, 'layout_' + ++seq)
      await link('property_has_layout', 'property', key)
      if (hasStructure) await link('layout_has_structure', key, 'structure')
    }
    if (number(b[3]) > 0 && number(b[3]) + number(b[4]) === number(b[5])) {
      await space('Building', true, false, {
        built_year: property.property_structure_built_year,
        size_square_feet: number(b[5]),
        heated_area_sq_ft: number(b[3]),
      })
    }
    const schedule = table('BldgBedBathHalf').slice(1)
    if (schedule.length && rooms) {
      for (const [label, ...counts] of schedule) {
        const i = ['Bedrooms', 'Bathrooms', 'Half-Bathrooms'].indexOf(label)
        if (i >= 0 && counts.reduce((total, x) => total + number(x), 0) !== rooms[i])
          throw Error('Conflicting room counts')
      }
    }
    if (rooms)
      for (const [i, count] of rooms.entries()) {
        for (let n = 0; n < count; n++)
          await space(['Bedroom', 'Full Bathroom', 'Half Bathroom / Powder Room'][i], true, false)
      }
    for (const [code, desc, size] of parts) {
      const kind = {
        BAS: 'Living Area',
        FOP: 'Open Porch',
        UOP: 'Open Porch',
        FSP: 'Screened Porch',
        USP: 'Screened Porch',
        FBM: 'Basement',
        UBM: 'Basement',
        FUS: 'Second Floor',
        FGD: 'Attached Garage',
        UGD: 'Attached Garage',
        UGR: 'Attached Garage',
        FGR: 'Attached Garage',
        FST: 'Storage Room',
        UST: 'Storage Room',
        FCP: 'Carport',
        UCP: 'Carport',
      }[code]
      if (kind && number(size) > 0)
        await space(kind, !code.startsWith('U'), /Porch|Carport/.test(kind), {
          size_square_feet: number(size),
        })
    }
  }

  // County supports multiple deed links, including separate book/pages with identical sale facts.
  const sales = !$('table[id$="_gridviewParcelSalesData"]').length
    ? []
    : table(
        'SalesData',
        'Book|Page|Sale Date|Deed Type|Qualified/Unqualified|Sales Price|Vacant/Improved|Instrument Number',
      )
  const seen = new Set()
  for (const [i, row] of sales.entries()) {
    const [book, page, stamp, type, , price] = row
    if (row.length !== 8) throw invalidSourceRecord;
    const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(stamp)
    const date = m && m[3] + '-' + m[1] + '-' + m[2]
    if (
      !date ||
      date <= '1900-01-01' ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw invalidSourceRecord;
    const key = book + '/' + page
    if (book && page && seen.has(key)) throw Error('Repeated deed reference')
    seen.add(key)
    const sale = { ownership_transfer_date: date }
    if (number(price) > 0) sale.purchase_price_amount = number(price)

    const name = await emit('sales_history', sale, 'sales_history_' + i)
    await link('property_has_sales_history', 'property', name)
    if (book && page) {
      const deed = { book, page }
      if (type === 'WD') deed.deed_type = 'Warranty Deed'
      if (type === 'QC') deed.deed_type = 'Quitclaim Deed'
      const ref = await emit('deed', deed, 'deed_' + i)
      await link('sales_history_has_deed', name, ref)
      await link('deed_has_file', ref, 'file')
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
