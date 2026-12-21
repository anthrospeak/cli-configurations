import * as cheerio from 'cheerio'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function num(value) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value))
    throw Error('Invalid numeric field')
  return Number(value.replace(/,/g, ''))
}
function post(request) {
  if (
    request.url !== url ||
    request.method !== 'POST' ||
    request.multiValueQueryString ||
    !request.body
  )
    throw Error('Unexpected Cabarrus POST')
  const fields = {}
  for (const pair of request.body.split('&')) {
    const [key, raw] = pair.split('=').map(decodeURIComponent)
    if (Object.hasOwn(fields, key)) throw Error('Duplicate form field')
    fields[key] = raw
  }
  return fields
}
function checkId(input, id) {
  if (
    typeof id !== 'string' ||
    !/^\d{14}$/.test(id) ||
    /^0+$/.test(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
}
async function context(
  { input, readCapture, writeJson, writeRelationship },
  primary,
) {
  const captures = input.captures.captures
  const key = (name) => 'source_http_request_' + name
  let seq = 0
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const requests = {}
  for (const { name, request } of captures) {
    if (!input.capture_documents[name] || Object.hasOwn(requests, name))
      throw Error('Missing or duplicate capture')
    requests[name] = request
    await writeJson(key(name), request)
    await link(
      'source_http_request_has_source_document',
      key(name),
      input.capture_documents[name],
    )
  }
  async function put(type, data, name = type, source = primary) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }
  async function page(name) {
    const $ = cheerio.load(await readCapture(name))
    if (!/Cabarrus County, NC/.test(clean($('body').text())))
      throw invalidSourceRecord;
    return $
  }
  async function property(data, address, label) {
    await put('property', data)
    await put('normalized_address', address)
    await link('property_has_address', 'property', 'normalized_address')
    const legal = data.property_legal_description_text || ''
    await put('location', {
      lot: /\bLT ([\w-]+)/.exec(legal)?.[1] || null,
      block: /\bBLK ([\w-]+)/.exec(legal)?.[1] || null,
      township: null,
      section: null,
      range: null,
    })
    await link('property_has_location', 'property', 'location')
    await put('file', {
      name: 'Cabarrus County ' + label + ' ' + data.parcel_identifier,
      original_url: url,
    })
    await link('property_has_file', 'property', 'file')
  }
  return { requests, put, link, page, property, key }
}
function site(line) {
  const tokens = clean(line).toUpperCase().split(' ')
  if (
    /\b(?:UNKNOWN|UNASSIGNED|NONE|UNNAMED|NULL|NO ADDRESS|NO SITUS|NO NAME|NOT AVAILABLE|NOT ASSIGNED|UNAVAILABLE|TBD|TBA|VACANT|MULTIPLE|VARIOUS|NA|UNADDRESSED|PO BOX|P O BOX)\b/.test(
      tokens.join(' '),
    )
  )
    throw invalidSourceRecord;
  const number = tokens.shift()
  const dir = /^(N|S|E|W|NE|SW|NW|SE)$/
  const pre = dir.test(tokens[0]) ? tokens.shift() : null
  const suffixes =
    'Aly Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres Rdg Walk'.split(
      ' ',
    )
  const idx = tokens.findIndex(
    (t, i) => i > 0 && suffixes.some((v) => v.toUpperCase() === t),
  )
  const street = tokens.splice(0, Math.max(0, idx)).join(' ')
  const type = tokens.shift()
  const suffix = suffixes.find((v) => v.toUpperCase() === type)
  const post = dir.test(tokens[0]) ? tokens.shift() : null
  let unit = null
  if (/^(UNIT|APT|SUITE|STE|#)$/.test(tokens[0])) {
    tokens.shift()
    unit = tokens.shift() || ''
  } else if (tokens[0]?.startsWith('#')) unit = tokens.shift().slice(1)
  const city = tokens.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(street + ' ' + city) ||
    (pre && post) ||
    (unit != null && !/^[A-Z0-9-]+$/.test(unit)) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Cabarrus',
    city_name: city || null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    route_number: null,
  }
}
const url = 'https://tax.cabarruscounty.us/RealEstate.aspx'
const prefix =
  'ctl00$contentplaceholderRealEstateSearch$usercontrolRealEstateSearch$'
const target =
  'ctl00$contentplaceholderRealEstateSearchResults$usercontrolRealEstateSearchResult$gridviewSearchResults'
function parcelRow($, id) {
  const grid = $('table[id$="_gridviewSearchResults"]')
  const cells = grid.find('tr').last().find('td')
  if (
    grid.length !== 1 ||
    grid.find('tr').length !== 2 ||
    cells.length !== 9 ||
    clean(cells.eq(0).text()) !== id ||
    clean(grid.find('th').eq(2).text()) !== 'Property Address'
  )
    throw invalidSourceRecord;
  const address = clean(cells.eq(2).text())
  site(address)
  return address
}
function grid($, key) {
  const table = $('table[id$="_gridview' + key + '"]')
  if (table.length > 1 || table.find('a[href*="Page$"]').length)
    throw Error('Ambiguous or paged ' + key)
  return table
    .find('tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .find('td,th')
        .toArray()
        .map((x) => clean($(x).text())),
    )
}
function sales($) {
  const [header, ...rows] = grid($, 'ParcelSalesData')
  if (!header) return []
  if (
    header.join('|') !==
    'Book|Page|Sale Date|Deed Type|Qualified/Unqualified|Sales Price|Vacant/Improved|Instrument Number'
  )
    throw invalidSourceRecord;
  const seen = new Set()
  return rows
    .map((row) => {
      const [book, page, raw, code, , amount, , instrument] = row
      const d = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(raw)
      const date = d && [d[3], d[1], d[2]].join('-')
      if (
        row.length !== 8 ||
        !date ||
        date <= '1900-01-01' ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date
      )
        throw invalidSourceRecord;
      const sale = { ownership_transfer_date: date }
      if (amount && num(amount) > 0) sale.purchase_price_amount = num(amount)
      const deed = {}
      if (book && page && Number(book) && Number(page)) {
        const key = book + '/' + page
        if (seen.has(key)) throw Error('Duplicate or conflicting deed')
        seen.add(key)
        deed.book = book
        deed.page = page
      }
      if (instrument && instrument !== code && /\d/.test(instrument))
        deed.instrument_number = instrument
      const type = {
        GW: 'Warranty Deed',
        WD: 'Warranty Deed',
        SW: 'Special Warranty Deed',
        QC: 'Quitclaim Deed',
      }[code]
      if (type) deed.deed_type = type
      return { sale, deed }
    })
    .sort((a, b) =>
      b.sale.ownership_transfer_date.localeCompare(
        a.sale.ownership_transfer_date,
      ),
    )
}
async function assessment(helpers) {
  const { input } = helpers
  const ctx = await context(helpers, 'assessment')
  const { requests, page, property, link, key } = ctx
  if (Object.keys(requests).length !== 2)
    throw Error('Expected results and assessment')
  const $ = await page('assessment'),
    list = await page('results')
  function summary(field) {
    const node = $(
      '[id$="_usercontrolRealEstateParcelSummaryInfo_' + field + '"]',
    )
    if (node.length !== 1) throw Error('Missing assessment field ' + field)
    return clean(node.text())
  }
  const id = summary('LabelParcelNumber')
  checkId(input, id)
  const year = $('select[id$="_dropdownlistTaxYear"] option[selected]').attr(
    'value',
  )
  if (!/^20\d\d$/.test(year)) throw invalidSourceRecord;
  for (const name of ['results', 'assessment']) {
    const fields = post(requests[name])
    if (
      ['Sheet', 'Block', 'Parcel', 'Interest']
        .map((k) => fields[prefix + 'ctrlParcelNumber$txt' + k])
        .join('') !== id ||
      fields[prefix + 'dropdownlistTaxYear'] !== year ||
      (name === 'results'
        ? fields[prefix + 'buttonSearch'] !== 'Search'
        : fields.__EVENTTARGET !== target ||
          fields.__EVENTARGUMENT !== 'Select$0')
    )
      throw invalidSourceRecord;
  }
  const address = parcelRow($, id)
  const row = grid($, 'SearchResults')[1]
  if (
    parcelRow(list, id) !== address ||
    JSON.stringify(grid(list, 'SearchResults')[1]) !== JSON.stringify(row) ||
    row[3] !== summary('labelAccountNumber') ||
    row[7] !== summary('labelLegalDescription') ||
    row[8] !== summary('lblAltParcelNumberValue')
  )
    throw invalidSourceRecord;
  const buildings = grid($, 'ParcelBuilding').slice(1)
  if (
    buildings.length !== num(row[1]) ||
    buildings.length > 1 ||
    buildings.some(
      (b) =>
        b.length !== 16 ||
        b[8] !== address ||
        num(b[6]) !== num(summary('labelBuilding')) ||
        num(b[3]) + num(b[4]) !== num(b[5]),
    )
  )
    throw invalidSourceRecord;
  const b = buildings[0]
  const land = grid($, 'ParcelMarketLandData')
    .slice(2)
    .filter((r) => r[0] !== 'Total Market')
  const use = grid($, 'ParcelBldgUseModel')[1]?.[0] || ''
  const townhouse = use.endsWith(' - SINGLE FAMILY TOWNHOUSE')
  const house = use.endsWith(' - SINGLE FAMILY RESIDENTIAL')
  const data = {
    parcel_identifier: id,
    property_legal_description_text: row[7] || null,
    property_type: b ? 'Building' : 'LandParcel',
  }
  if (land.length === 1 && land[0][2]) data.zoning = land[0][2]
  const subdivision = /^LT [\w-]+ (.+?)(?: MAP \d+)?$/.exec(row[7])
  if (subdivision) data.subdivision = subdivision[1]
  if (b) {
    if (/^\d{4}$/.test(b[1]) && num(b[1]) > 0)
      data.property_structure_built_year = num(b[1])
    if (/^\d{4}$/.test(b[2]) && num(b[2]) > 0)
      data.property_effective_built_year = num(b[2])
    data.build_status = 'Improved'
    if (house || townhouse) {
      data.property_usage_type = 'Residential'
      data.number_of_units = 1
    }
    if (townhouse) data.structure_form = 'TownhouseRowhouse'
  }
  await property(data, site(address), 'assessment ' + year)
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    key('results'),
  )
  return { ...ctx, $, summary, id, row, b, land, year: Number(year), townhouse }
}
function blank(keys) {
  return Object.fromEntries(keys.split(' ').map((k) => [k, null]))
}
function party(raw) {
  const cleanName = raw.replace(/ SPOUSE$/, '')
  if (
    /\b(?:LLC|INC|CORP|LTD|L L P|LLP|LP|COMPANY|ASSOCIATION)\b/.test(cleanName)
  )
    return ['company', { name: cleanName, sunbiz_document_number: null }]
  if (
    !/^[A-Z'-]+(?: [A-Z'-]+){1,2}$/.test(cleanName) ||
    /\b(?:ET|HEIRS|TRUST|TRUSTEE|ESTATE|COUNTY|JR|SR|II|III|IV|UNKNOWN|NONE|REDACTED)\b/.test(
      cleanName,
    )
  )
    return
  const [last_name, first_name, middle_name] = cleanName
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase())
    .split(' ')
  return [
    'person',
    {
      first_name,
      last_name,
      middle_name: middle_name || null,
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      veteran_status: null,
      us_citizenship_status: null,
    },
  ]
}
function mailing(line, city, state, zip) {
  const m = /^(\d{5})(?:-(\d{4}))?$/.exec(zip)
  if (
    !m ||
    !city ||
    !/^([A-Z]{2})$/.test(state) ||
    !/^([A-Z '-]+)$/.test(city) ||
    /^(00000|99999)$/.test(m[1])
  )
    return
  const unit = / (?:STE|UNIT|APT|#) ?([A-Z0-9-]+)$/.exec(line)
  const street = unit ? line.slice(0, unit.index) : line
  let address
  try {
    address = site(street)
  } catch {
    // A suffixless two-word street may still be explicit in the mailing column.
    const plain = /^([1-9]\d*) ([A-Z]+ [A-Z]+)$/.exec(street)
    if (
      !plain ||
      /\b(UNKNOWN|NONE|UNASSIGNED|VACANT|NO ADDRESS|NULL|TBD)\b/.test(street)
    )
      return
    address = {
      street_number: plain[1],
      street_name: plain[2],
      street_pre_directional_text: null,
      street_post_directional_text: null,
      street_suffix_type: null,
      route_number: null,
      country_code: 'US',
    }
  }
  if (address.city_name) return
  delete address.county_name
  return {
    ...address,
    state_code: state,
    city_name: city,
    unit_identifier: unit?.[1] || address.unit_identifier || null,
    postal_code: m[1],
    plus_four_postal_code: m[2] || null,
  }
}
async function owners({ $, put, link, row }) {
  const ownerRows = grid($, 'ParcelOwnersData').slice(1)
  const names = new Set(row.slice(4, 6).filter(Boolean))
  const mails = new Map()
  for (const [i, fields] of ownerRows.entries()) {
    if (!names.has(fields[0]) || fields[1]) continue
    const owner = party(fields[0])
    if (!owner) continue
    const [type, data] = owner
    const id = await put(type, data, type + '_' + i)
    await link(type + '_has_property', id, 'property')
    const cell = $('table[id$="_gridviewParcelOwnersData"] tr')
      .eq(i + 1)
      .find('td')
      .eq(2)
    const lines = (cell.html() || '')
      .split(/<br\s*\/?>/i)
      .map(clean)
      .filter(Boolean)
    if (lines.length === 2 && /^C\/O /.test(lines[0])) lines.shift()
    if (lines.length !== 1) continue
    const mail = mailing(lines[0], ...fields.slice(3))
    if (!mail) continue
    const key = JSON.stringify(mail)
    if (!mails.has(key))
      mails.set(
        key,
        await put('normalized_address', mail, 'normalized_address_mail_' + i),
      )
    await link(type + '_has_mailing_address', id, mails.get(key))
  }
}
async function building({ $, b, put, link, townhouse }) {
  const elements = grid($, 'ParcelBldgStructElmts').slice(1)
  const has = (k, v) => elements.some((r) => r[0] === k && r[1] === v)
  const sections = grid($, 'ParcelBldgSubarea').slice(1)
  const area = (code) =>
    sections.filter((r) => r[0] === code).reduce((n, r) => n + num(r[2]), 0)
  const structure = blank(
    'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
  )
  structure.number_of_buildings = 1
  if (townhouse) structure.attachment_type = 'Attached'
  if (has('Sub Floor System', '4-Plywood'))
    structure.subfloor_material = 'Plywood'
  if (has('Sub Floor System', '2-Slab on Grade-Residential/Commercial')) {
    structure.foundation_type = 'Slab on Grade'
    structure.subfloor_material = 'Concrete Slab'
  }
  if (has('Interior Wall Construction', '5-Drywall/Sheetrock'))
    structure.interior_wall_surface_material_primary = 'Drywall'
  if (has('Roofing Cover', '03-Asphalt or Composition Shingle'))
    structure.roof_material_type = 'Shingle'
  if (has('Roofing Structure', '03-Gable')) structure.roof_design_type = 'Gable'
  const floors = elements
    .filter((r) => r[0] === 'Interior Floor Cover')
    .map(
      (r) =>
        ({
          '08-Sheet Vinyl': 'Sheet Vinyl',
          '14-Carpet': 'Carpet',
          '11-Ceramic Clay Tile': 'Ceramic Tile',
        })[r[1]],
    )
  if (floors[0]) structure.flooring_material_primary = floors[0]
  if (floors[1]) structure.flooring_material_secondary = floors[1]
  if (area('BAS')) structure.finished_base_area = area('BAS')
  if (area('FUS')) structure.finished_upper_story_area = area('FUS')
  await put('structure', structure)
  await link('property_has_structure', 'property', 'structure')
  const utility = blank(
    'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
  )
  if (has('Air Conditioning Type', '03-Central'))
    utility.cooling_system_type = 'CentralAir'
  if (has('Heating Type', '10-Heat Pump'))
    utility.heating_system_type = 'HeatPump'
  if (has('Heating Type', '04-Forced Air - Ducted'))
    utility.heating_system_type = 'Central'
  if (has('Heating Fuel', '04-Electric')) utility.heating_fuel_type = 'Electric'
  await put('utility', utility)
  await link('property_has_utility', 'property', 'utility')
  let seq = 0
  const counts = {}
  async function space(type, details = {}) {
    counts[type] = (counts[type] || 0) + 1
    const layout = {
      ...blank(
        'space_type space_type_index flooring_material_type size_square_feet has_windows window_design_type window_material_type window_treatment_type is_finished furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues is_exterior pool_condition pool_surface_type pool_water_quality',
      ),
      space_type: type,
      space_type_index: String(counts[type]),
      building_number: 1,
      is_finished: true,
      is_exterior: false,
      ...details,
    }
    const key = await put('layout', layout, 'layout_' + ++seq)
    await link('property_has_layout', 'property', key)
    await link('layout_has_structure', key, 'structure')
    return key
  }
  const heated = num(b[3])
  const main = await space('Building', {
    built_year: num(b[1]),
    size_square_feet: num(b[5]),
    heated_area_sq_ft: heated,
    ...(heated === area('BAS') + area('FUS')
      ? { livable_area_sq_ft: heated }
      : {}),
  })
  await link('layout_has_utility', main, 'utility')
  const beds = grid($, 'ParcelBldgBedBathHalf').slice(1)
  const totals = elements
    .find((r) => r[0] === 'Bedrooms/Bathrooms/Half-Bathrooms')?.[1]
    .split('/')
  for (const [i, [source, type]] of [
    ['Bedrooms', 'Bedroom'],
    ['Bathrooms', 'Full Bathroom'],
    ['Half-Bathrooms', 'Half Bathroom / Powder Room'],
  ].entries()) {
    const levels =
      beds
        .find((r) => r[0] === source)
        ?.slice(1)
        .map(num) || []
    if (totals && levels.reduce((a, b) => a + b, 0) !== num(totals[i]))
      throw Error('Disagreeing room counts')
    for (const [level, count] of levels.entries()) {
      if (count > 100 || !Number.isInteger(count))
        throw Error('Invalid room count')
      for (let n = 0; n < count; n++)
        await space(type, level === 0 ? { floor_level: '1st Floor' } : {})
    }
  }
  for (const [code, , size] of sections) {
    const type = { FGD: 'Attached Garage', FOP: 'Open Porch' }[code]
    if (type)
      await space(type, {
        size_square_feet: num(size),
        is_exterior: code === 'FOP',
      })
  }
}
async function mapPreparedRecord(helpers) {
  const ctx = await assessment(helpers)
  const { $, summary, id, row, b, year, land, put, link } = ctx
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await owners(ctx)
  const acreage = /^([\d.]+) AC$/.exec(row[6])
  // The lexicon defines length parallel to the street (frontage) and width as depth.
  const lot = blank(
    'lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues',
  )
  if (acreage) {
    lot.lot_size_acre = num(acreage[1])
    lot.lot_type =
      lot.lot_size_acre > 0.25
        ? 'GreaterThanOneQuarterAcre'
        : 'LessThanOrEqualToOneQuarterAcre'
  }
  if (land.length === 1) {
    if (Number(land[0][3]) > 0) lot.lot_length_feet = num(land[0][3])
    if (Number(land[0][4]) > 0) lot.lot_width_feet = num(land[0][4])
  }
  const extras = grid($, 'ParcelOBXFData').slice(1)
  if (extras.some((r) => r[2] === 'FEN PVC PR')) lot.fencing_type = 'Vinyl'
  const drive = extras.find((r) => r[2] === 'DRIVE CON')
  if (drive) {
    lot.driveway_material = 'Concrete'
    lot.paving_type = 'Concrete'
    if (
      num(drive[5]) > 0 &&
      ((!num(drive[3]) && !num(drive[4])) ||
        num(drive[3]) * num(drive[4]) === num(drive[5]))
    )
      lot.paving_area_sqft = num(drive[5])
  }
  await put('lot', lot)
  await link('property_has_lot', 'property', 'lot')
  const total = num(summary('labelParcelValueTotal'))
  const improvements = num(summary('labelBuilding')),
    outbuildings = num(summary('labelOutbuilding')),
    landValue = num(summary('labelLand'))
  if (total !== improvements + outbuildings + landValue)
    throw Error('Inconsistent assessment')
  const tax = {
    tax_year: year,
    property_assessed_value_amount: total,
    property_land_amount: landValue,
    property_building_amount: improvements,
    property_taxable_value_amount: num(summary('labelTaxableValue')),
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  if (b && b[13]) tax.building_replacement_cost_amount = num(b[13])
  await put('tax', tax)
  await link('property_has_tax', 'property', 'tax')
  for (const [i, [kind, , district]] of grid($, 'ParcelTaxCodesData')
    .slice(1)
    .entries()) {
    if (!district) continue
    const jurisdiction = await put(
      'tax_jurisdiction',
      {
        jurisdiction_name: district,
        jurisdiction_type:
          { County: 'County', City: 'Municipal', Fire: 'Fire District' }[
            kind
          ] || null,
      },
      'tax_jurisdiction_' + i,
    )
    await link('tax_has_tax_jurisdiction', 'tax', jurisdiction)
  }
  for (const [i, { sale, deed }] of sales($).entries()) {
    const saleName = await put('sales_history', sale, 'sales_history_' + i)
    await link('property_has_sales_history', 'property', saleName)
    if (deed.book || deed.instrument_number) {
      const name = await put('deed', deed, 'deed_' + i)
      await link('sales_history_has_deed', saleName, name)
    }
  }
  if (b) await building(ctx)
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
