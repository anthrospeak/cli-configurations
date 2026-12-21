import { load } from 'cheerio'
const url =
  'https://property.franklincountyauditor.com/_web/datalets/datalet.aspx'
const tidy = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function identify($, mode, card) {
  const pin = $('#hdXPin').val(),
    year = $('#hdTaxYear').val()
  const site = $('h1 .DataletHeaderBottomRight'),
    street = tidy(site.text()).toUpperCase()
  const text = tidy($('h1 .DataletHeaderTopLeft').text())
  const id = /^Parcel ID: (\d{3}-\d{6})-00$/.exec(text)?.[1]
  if (
    !id ||
    pin !== id.replace('-', '') + '00' ||
    $('#hdPin').val() !== pin ||
    $('#hdJur').val() !== '025' ||
    $('#hdMode').val() !== mode.toUpperCase() ||
    $('#hdCard').val() !== String(card) ||
    !/^20\d\d$/.test(year)
  )
    throw invalidSourceRecord;
  if (
    site.length !== 1 ||
    !/^[1-9]\d*[A-Z]? [A-Z0-9]/.test(street) ||
    /\b(UNKNOWN|UNASSIGNED|TBD|UNNAMED|VACANT|NONE|NULL|N\/A|NO ADDRESS|PENDING|UNAVAILABLE|NOT ASSIGNED)\b|[&,/]/.test(
      street,
    )
  )
    throw invalidSourceRecord;
  if (mode === 'profileall') {
    const row = $('#Owner tr').filter(
      (_, tr) =>
        tidy($(tr).children().first().text()) === 'Site (Property) Address',
    )
    if (
      row.length !== 1 ||
      tidy(row.children().eq(1).text()).toUpperCase() !== street
    )
      throw invalidSourceRecord;
  }
  return { pin, year, street, id }
}

function address(line, zip) {
  const text = tidy(line).toUpperCase().replace(/\./g, '')
  const parts =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9 '-]+?)(?: (?:APT|UNIT|SUITE|STE|#) *([A-Z0-9-]+))?$/.exec(
      text,
    )
  if (
    !parts ||
    !/^[0-9]{5}(?:-\d{4})?$/.test(zip) ||
    /^0{5}/.test(zip) ||
    !/^[A-Z0-9]/.test(parts[2]) ||
    !/([A-Z])/.test(parts[2]) ||
    /\b(?:UNKNOWN|NONE|NULL|UNNAMED|NO ADDRESS|TBD|VACANT|UNASSIGNED|PENDING|UNAVAILABLE|NOT ASSIGNED|MULTIPLE|UNDETERMINED|NA)\b/.test(
      text,
    ) ||
    /\b(?:APT|UNIT|SUITE|STE|AND|OR)\b|\b\d+\b/.test(parts[2])
  )
    throw invalidSourceRecord;
  const words = parts[2].split(' ')
  const dir = (s) => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s)
  const post = dir(words[words.length - 1]) ? words.pop() : null
  const last = words[words.length - 1]
  const suffix =
    {
      BL: 'BLVD',
      AV: 'AVE',
      BOULEVARD: 'BLVD',
      AVENUE: 'AVE',
      DRIVE: 'DR',
      ROAD: 'RD',
      STREET: 'ST',
      LANE: 'LN',
      COURT: 'CT',
      PLACE: 'PL',
      CIRCLE: 'CIR',
      PARKWAY: 'PKWY',
      TERRACE: 'TER',
      TRAIL: 'TRL',
    }[last] || last
  const hasSuffix =
    words.length > 1 &&
    /^(ST|RD|DR|LN|AVE|BLVD|CT|PL|CIR|PKWY|TER|TRL|WAY|LOOP|RDG|XING|SQ|RUN|BND|PLZ|HWY|GRV|HL|VW|PT|GLN|PASS|PATH|WALK|PIKE|CV|PARK|HTS|LK|MNR|CRK|LNDG|ROW|ALY)$/.test(
      suffix,
    )
  if (hasSuffix) words.pop()
  const pre = words.length > 1 && dir(words[0]) ? words.shift() : null
  if (!words.length || words.some(dir) || !/[A-Z]/.test(words.join('')))
    throw Error('Unclear street name')
  return {
    street_number: parts[1],
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: hasSuffix
      ? suffix[0] + suffix.slice(1).toLowerCase()
      : null,
    unit_identifier: parts[3] || null,
    route_number: null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.split('-')[1] || null,
    city_name: null,
    state_code: 'OH',
    country_code: 'US',
    county_name: 'Franklin',
  }
}

async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  async function emit(type, name, fields, ...sources) {
    await writeJson(name, fields)
    for (const s of sources)
      await link(type + '_has_source_http_request', name, source(s))
  }
  const captures = input.captures.captures
  if (new Set(captures.map((c) => c.name)).size !== captures.length)
    throw invalidSourceRecord;
  for (const { name, request } of captures) {
    await writeJson(source(name), request)
    const doc = input.capture_documents?.[name]
    if (doc)
      await link('source_http_request_has_source_document', source(name), doc)
  }

  const pages = {}
  let profile
  for (const { name, request } of captures) {
    const mode = name.replace(/-\d+$/, '').replace('-', '_')
    const q = request.multiValueQueryString
    const card = Number(name.match(/-(\d+)$/)?.[1] || 1)
    const $ = load(await readCapture(name))
    const page = identify($, mode, card)
    profile = profile || page
    if (
      request.method !== 'GET' ||
      request.url !== url ||
      q.mode.join() !== mode ||
      q.pin.join() !== page.pin ||
      q.UseSearch.join() !== 'no' ||
      (card > 1 &&
        (q.card.join() !== String(card) || q.taxyr.join() !== page.year)) ||
      profile.pin !== page.pin ||
      profile.street !== page.street ||
      profile.year !== page.year
    )
      throw invalidSourceRecord;
    const tables = {}
    $('table[id]').each((_, el) => {
      const key = $(el).attr('id')
      if (!key || key === 'Table1') return
      const rows = $(el)
        .find('tr')
        .toArray()
        .map((tr) =>
          $(tr)
            .children('td,th')
            .toArray()
            .map((td) => tidy($(td).text())),
        )
        .filter((row) => row.some(Boolean))
      if (tables[key]) throw Error('Duplicate table ' + key)
      tables[key] = rows
    })
    pages[name] = tables
  }
  const { id, street, year } = profile
  const p = pages.profileall
  function pairs(rows) {
    const named = rows.filter((r) => r[0])
    if (new Set(named.map((r) => r[0])).size !== named.length)
      throw Error('Duplicate Auditor field')
    return Object.fromEntries(named)
  }
  function number(s) {
    if (s == null || s === '') return null
    if (!/^\$?(?:\d{1,3}(?:,\d{3})+|\d+|\d*\.\d+)$/.test(s))
      throw Error('Invalid numeric value ' + s)
    return Number(s.replace(/[$,]/g, ''))
  }
  const status = pairs(p[year + ' Tax Status'])
  if (!status['Tax District']?.startsWith(id.slice(0, 3) + ' - '))
    throw invalidSourceRecord;
  const site = address(street, status['Zip Code'])
  const muni = status['City/Village']
  if (muni && /^[A-Z][A-Z .'-]+ (CITY|VILLAGE)$/.test(muni))
    site.municipality_name = muni.replace(/ (CITY|VILLAGE)$/, '')
  const start = p.Owner.findIndex((r) => r[0] === 'Legal Description')
  const end = p.Owner.findIndex((r) => r[0] === 'Legal Acres')
  if (
    start < 0 ||
    end <= start ||
    p.Owner.slice(start + 1, end).some((r) => r[0])
  )
    throw Error('Unclear legal description')
  const legal = tidy(
    p.Owner.slice(start, end)
      .map((r) => r[1])
      .join(' '),
  )
  const use = status['Land Use']
  if (
    !/^\d+ - ONE-FAM DWLG\b/.test(use) ||
    status['Property Class'] !== 'R - Residential'
  )
    throw Error('Expected a single family residence')
  const dwelling = p['Dwelling Data']
  if (
    dwelling?.length !== 2 ||
    dwelling[0].join('|') !==
      'Yr Built|Tot Fin Area|Rooms|Bedrooms|Full Baths|Half Baths' ||
    dwelling[1].length !== 6
  )
    throw invalidSourceRecord;
  const [built, area, rooms, beds, full, half] = dwelling[1].map(number)
  if (!(built > 0 && built <= Number(year) && area > 0))
    throw invalidSourceRecord;
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: 'SingleFamily',
    property_usage_type: 'Residential',
    build_status: 'Improved',
    property_structure_built_year: built,
    livable_floor_area: String(area),
  }

  const res = pages.residential
  const home = pairs(res['Residential Building']),
    levels = pairs(res['Finished Area (Sq Ft)'])
  const num = (k) => number(home[k])
  if (
    home['Use Code'] !== use ||
    home['Card Number'] !== '1' ||
    num('Year Built') !== built ||
    number(levels['Total Finished Area']) !== area ||
    num('Finished Area Above Grade') !==
      number(levels['Finished Above Grade']) ||
    num('Bedrooms') !== beds ||
    num('Total Rooms') !== rooms ||
    num('Full Baths') !== full ||
    num('Half Baths') !== half
  )
    throw invalidSourceRecord;
  property.property_effective_built_year = num('Effective Year')
  property.number_of_units = num('Living Units')
  if (property.number_of_units === 1) property.number_of_units_type = 'One'
  else if (property.number_of_units !== null)
    throw Error('Conflicting unit count')

  await emit('property', 'property', property, 'profileall', 'residential')
  await emit('normalized_address', 'normalized_address', site, 'profileall')
  await link('property_has_address', 'property', 'normalized_address')

  const location = { township: null, range: null, section: null, block: null }
  const lotId = /\bLOT ([A-Z0-9]+)(?: BLK ([A-Z0-9-]+))?$/.exec(legal)
  if (lotId && !/\b(?:PT|PART|LOTS|AND)\b|&/.test(legal)) {
    location.lot = lotId[1]
    location.block = lotId[2] || null
  }
  await emit('location', 'location', location, 'profileall')
  await link('property_has_location', 'property', 'location')
  async function fileFor(key, title) {
    const request = captures.find((c) => c.name === key).request
    const query = Object.entries(request.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]))
      .join('&')
    const file = 'file_' + key.replace(/-/g, '_')
    await emit(
      'file',
      file,
      {
        name: 'Franklin County Auditor ' + id + ' ' + title,
        original_url: url + '?' + query,
      },
      key,
    )
    await link('property_has_file', 'property', file)
    return file
  }

  await emit('parcel', 'parcel', { parcel_identifier: id }, 'profileall')
  await link('property_has_parcel', 'property', 'parcel')
  const land = p['Site Data']
  if (land.length !== 2 || land[0].join('|') !== 'Frontage|Depth|Acres')
    throw Error('Unclear parcel area')
  const [frontage, depth, acres] = land[1].map(number)
  if (acres || frontage || depth) {
    const lot = {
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
    lot.lot_width_feet = depth || null
    lot.lot_length_feet = frontage || null
    if (acres) {
      lot.lot_size_acre = acres
      lot.lot_type =
        acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre'
    }
    await emit('lot', 'lot', lot, 'profileall')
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
  structure.architectural_style_type =
    {
      RANCH: 'Ranch',
      COLONIAL: 'Colonial',
      TUDOR: 'Tudor',
      VICTORIAN: 'Victorian',
      CONTEMPORARY: 'Contemporary',
      CRAFTSMAN: 'Craftsman',
    }[home.Style] || null
  structure.exterior_wall_material_primary =
    { '7-BRICK': 'Brick', '2-STUCCO': 'Stucco' }[home['Exterior Wall Type']] ||
    null
  structure.number_of_stories = num('Number of Stories')
  structure.foundation_type =
    {
      'FULL BASEMENT': 'Full Basement',
      '1/2 BASEMENT 1/2 CRAWL': 'Partial Basement',
      '1/4 BASEMENT 3/4 CRAWL': 'Partial Basement',
      'PARTIAL BASEMENT': 'Partial Basement',
      'CRAWL SPACE': 'Crawl Space',
    }[home.Basement] || null
  structure.finished_base_area = number(levels['Level 1'])
  const upper = Object.entries(levels).filter(([k]) => /^Level [2-9]$/.test(k))
  if (
    structure.finished_base_area +
      upper.reduce((sum, [, x]) => sum + number(x), 0) !==
    num('Finished Area Above Grade')
  )
    throw invalidSourceRecord;
  if (upper.length)
    structure.finished_upper_story_area = upper.reduce(
      (sum, [, x]) => sum + number(x),
      0,
    )
  if (
    structure.foundation_type?.includes('Basement') &&
    num('Finished Area Below Grade') !== null
  )
    structure.finished_basement_area = num('Finished Area Below Grade')
  await emit('structure', 'structure', structure, 'residential')
  await link('property_has_structure', 'property', 'structure')
  const blank = {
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
  const layout = {
    ...blank,
    space_type: 'Building',
    space_type_index: '1',
    building_number: 1,
    built_year: built,
    livable_area_sq_ft: area,
    is_finished: true,
    is_exterior: false,
  }
  await emit('layout', 'layout', layout, 'residential', 'profileall')
  await link('property_has_layout', 'property', 'layout')
  await link('layout_has_structure', 'layout', 'structure')
  let index = 0
  async function space(type, finished = true, size = null) {
    const name = 'layout_' + ++index
    await emit(
      'layout',
      name,
      {
        ...blank,
        space_type: type,
        space_type_index: '1.' + index,
        building_number: 1,
        is_finished: finished,
        is_exterior: false,
        size_square_feet: size,
      },
      'residential',
    )
    await link('property_has_layout', 'property', name)
    await link('layout_has_layout', 'layout', name)
  }
  for (const [label, type] of Object.entries({
    Bedrooms: 'Bedroom',
    'Full Baths': 'Full Bathroom',
    'Half Baths': 'Half Bathroom / Powder Room',
    'Family Rooms': 'Family Room',
    'Dining Rooms': 'Dining Room',
  })) {
    const n = num(label)
    if (n !== null && (!Number.isInteger(n) || n > 100))
      throw Error('Invalid room count')
    for (let i = 0; i < n; i++) await space(type)
  }
  for (const [i, label] of [
    'First Floor',
    'Second Floor',
    'Third Floor',
    'Fourth Floor',
  ].entries()) {
    const size = number(levels['Level ' + (i + 1)])
    if (size) await space(label, true, size)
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
  if (home['Well\\Septic'] === 'Well / Septic') {
    utility.water_source_type = 'Well'
    utility.sewer_type = 'Septic'
  }
  if (num('Fixtures') !== null) utility.plumbing_fixture_count = num('Fixtures')
  if (utility.water_source_type || utility.plumbing_fixture_count != null) {
    await emit('utility', 'utility', utility, 'residential')
    await link('property_has_utility', 'property', 'utility')
    await link('layout_has_utility', 'layout', 'utility')
  }

  {
    const summary = pages.histvalue['Value History']
    if (
      summary[0].join('|') !== 'Year|Auditor’s Appraised Value|Taxable Value' ||
      summary.length < 2 ||
      Object.keys(pages).filter((k) => k.startsWith('histvalue')).length !==
        summary.length - 1
    )
      throw invalidSourceRecord;
    const district = status['School District'].replace(
      / \[SD Income Tax\]$/,
      '',
    )
    if (!/^\d+ - .+/.test(district)) throw Error('Unclear school district')
    await emit(
      'tax_jurisdiction',
      'tax_jurisdiction',
      { jurisdiction_name: district, jurisdiction_type: 'School District' },
      'profileall',
    )
    for (const [index, row] of summary.entries()) {
      const key =
        index === 0
          ? 'profileall'
          : index === 1
            ? 'histvalue'
            : 'histvalue-' + index
      const card = pages[key]
      const y = index === 0 ? year : row[0]
      if (
        !/^\d{4}$/.test(y) ||
        (index &&
          (y >= (index === 1 ? year : summary[index - 1][0]) ||
            card['Value History Details'][0].join() !== 'TAX YEAR,' + y ||
            JSON.stringify(card['Value History']) !== JSON.stringify(summary)))
      )
        throw invalidSourceRecord;
      // The profile table ID ends at the unescaped apostrophe in Auditor's.
      const app = card[index ? 'Auditor’s Appraised Value' : year + ' Auditor']
      const tax = card[index ? 'Taxable Value' : year + ' Taxable Value']
      function values(table, label) {
        if (table[0].join('|') !== '|Land|Improvements|Total')
          throw Error('Unexpected valuation columns')
        const found = table.filter((r) => r[0] === label)
        if (found.length !== 1 || found[0].length !== 4)
          throw Error('Incomplete valuation')
        const nums = found[0].slice(1).map(number)
        if (nums.includes(null) || nums[0] + nums[1] !== nums[2])
          throw Error('Valuation totals conflict')
        return nums
      }
      const [land, building, market] = values(app, 'Total')
      const taxable = values(tax, 'Total')[2]
      const exempt = values(tax, 'Exempt')[2]
      for (const table of [app, tax]) {
        const rows = ['Base', 'TIF', 'Exempt'].map((k) => values(table, k))
        if (
          values(table, 'Total').some(
            (v, i) => v !== rows.reduce((total, row) => total + row[i], 0),
          )
        )
          throw invalidSourceRecord;
      }
      if (exempt || values(tax, 'TIF')[2])
        throw invalidSourceRecord;
      if (index && (number(row[1]) !== market || number(row[2]) !== taxable))
        throw invalidSourceRecord;
      const facts = {
        tax_year: Number(y),
        property_market_value_amount: market,
        property_land_amount: land,
        property_building_amount: building,
        property_taxable_value_amount: taxable,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      }
      if (exempt === 0) facts.property_exemption_amount = 0
      const cauv = app.find((r) => r[0] === 'Cauv')
      if (cauv && number(cauv[1]) != null)
        facts.agricultural_valuation_amount = number(cauv[1])
      const name = 'tax_' + y
      await emit('tax', name, facts, key, ...(index > 1 ? ['histvalue'] : []))
      await link('property_has_tax', 'property', name)
      if (!index) {
        await link('tax_has_tax_jurisdiction', name, 'tax_jurisdiction')
      }
    }
  }

  {
    const summary = pages['sales-summary']['Sales Summary']
    if (
      summary[0].join('|') !==
        'Date|Grantee|Convey No|Inst Type|# of Parcels|Sale Price' ||
      summary.length < 2
    )
      throw invalidSourceRecord;
    const recent = pairs(p['Most Recent Transfer'])
    const latest = summary[1]
    if (
      latest[0] !== recent['Transfer Date'] ||
      latest[3] !== recent['Instrument Type'] ||
      number(latest[4]) !== number(recent['Parcel Count']) ||
      number(latest[5]) !== number(recent['Transfer Price'])
    )
      throw invalidSourceRecord;
    const keys = new Set()
    let previous,
      linked = false
    for (const [index, row] of summary.slice(1).entries()) {
      const [date, buyer, convey, code, count, amount] = row
      const [month, day, y] = date.split('-')
      const m =
        'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'
          .split(' ')
          .indexOf(month) + 1
      const iso = y + '-' + String(m).padStart(2, '0') + '-' + day
      if (
        row.length !== 6 ||
        !/^[A-Z]{3}-\d\d-\d{4}$/.test(date) ||
        new Date(iso).toISOString().slice(0, 10) !== iso ||
        iso === '1899-12-30' ||
        (previous && iso > previous) ||
        keys.has(row.join('|'))
      )
        throw invalidSourceRecord;
      previous = iso
      keys.add(row.join('|'))
      if (convey) {
        if (keys.has(convey)) throw Error('Conflicting conveyance identifier')
        keys.add(convey)
      }
      // Auditor instrument code notes 4, 6 and 7 identify administrative changes.
      if (['AG', 'AX', 'CB', 'XA', 'NE', 'LP'].includes(code)) continue
      const sale = { ownership_transfer_date: iso }
      if (count === '1' && amount !== '')
        sale.purchase_price_amount = number(amount)
      const name = 'sales_history_' + (index + 1)
      await emit(
        'sales_history',
        name,
        sale,
        'sales-summary',
        ...(index === 0 ? ['profileall'] : []),
      )
      if (!linked) await fileFor('sales-summary', 'Transfers')
      await link('property_has_sales_history', 'property', name)
      // The Auditor's Convey No is not the recorder's instrument number.
      const deedType = {
        GW: 'Warranty Deed',
        WD: 'Warranty Deed',
        SW: 'Special Warranty Deed',
        QC: 'Quitclaim Deed',
        SD: "Sheriff's Deed",
        TD: "Trustee's Deed",
        AD: "Administrator's Deed",
        GD: "Guardian's Deed",
        RD: "Receiver's Deed",
        TR: 'Transfer on Death Deed',
      }[code]
      if (deedType) {
        const deed = 'deed_' + (index + 1)
        await emit('deed', deed, { deed_type: deedType }, 'sales-summary')
        await link('sales_history_has_deed', name, deed)
      }
      const title = (s) => s[0] + s.slice(1).toLowerCase()
      const company =
        /\b(?:LLC|LTD|INC|CORP|LP|COMPANY|ASSOCIATION)\.?$/.test(buyer) &&
        !/[&@]/.test(buyer)
      if (company) {
        const who = 'company_' + (index + 1)
        await emit(
          'company',
          who,
          { name: buyer, sunbiz_document_number: null },
          'sales-summary',
        )
        await link('sales_history_has_company', name, who)
      } else if (
        !/\b(?:TR|TRUST|TRUSTEE|LLC|LTD|BANK|INC|CO|ASSOCIATION|CORP|COMPANY|ESTATE|HEIRS|AND|OR|ET AL|CITY|STATE|DEPARTMENT|UNITED STATES|SECRETARY|SURV)\b|[@(]/.test(
          buyer,
        )
      ) {
        for (const [i, party] of buyer.split(' & ').entries()) {
          const parts =
            /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z](?: [A-Z])?))?(?: (JR|SR|II|III|IV))?$/.exec(
              party,
            )
          if (!parts) continue
          const who = 'person_' + (index + 1) + '_' + (i + 1)
          await emit(
            'person',
            who,
            {
              last_name: title(parts[1]),
              first_name: title(parts[2]),
              middle_name: parts[3] || null,
              prefix_name: null,
              suffix_name:
                { JR: 'Jr.', SR: 'Sr.' }[parts[4]] || parts[4] || null,
              birth_date: null,
              us_citizenship_status: null,
              veteran_status: null,
            },
            'sales-summary',
          )
          await link('sales_history_has_person', name, who)
        }
      }

      linked = true
    }
    if (!linked) throw Error('No transfer records')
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
