import * as cheerio from 'cheerio'
const base = 'https://revenue.stlouisco.com/RealEstate/'
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
function locator(id) {
  if (typeof id !== 'string' || !/^\d{2}[A-Z]\d{6}$/.test(id))
    throw invalidSourceRecord;
  return id
}
function address(line) {
  const match =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+?) (AVE|RD|DR|CT|BLVD|ST|PL|TER|LN|HWY|WAY|CIR|PKWY|TRL|RUN|PLZ|PARK|SQ|XING|PASS|PT|CV|WALK|LOOP|PATH|HL|GLN|GRV|EXPY|TRCE|MDWS|RDG|BND|HLS|CTR|GLNS|EST|ESTS|PIKE|RIDGE|COURT|DRIVE|STREET|ROAD|PLACE|AVENUE|LANE|CIRCLE)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?, ([A-Z .'-]+), ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
      line,
    )
  if (!match) throw Error('Unresolved property address or unit')
  const [, number, pre, name, suffix, post, unit, city, state, zip, plus] = match
  if (
    /^9{5,}$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/[A-Z]/.test(city) ||
    /\b(NE|NW|SE|SW|N|S|E|W|APT|UNIT|STE|SUITE)\b/.test(name) ||
    /\b(UNKNOWN|UNK|UNNAMED|N A|NA|TBD|NONE|NULL|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO STREET|NO NAME|REDACTED|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|UNINCORPORATED|PO BOX|BOX|XXX+)\b/.test(
      [name, unit, city].join(' '),
    ) ||
    (unit && /^[0-]+$/.test(unit)) ||
    zip === '00000'
  )
    throw invalidSourceRecord;
  const long = {
    RIDGE: 'Rdg',
    COURT: 'Ct',
    DRIVE: 'Dr',
    STREET: 'St',
    ROAD: 'Rd',
    PLACE: 'Pl',
    AVENUE: 'Ave',
    LANE: 'Ln',
    CIRCLE: 'Cir',
  }
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: long[suffix] || suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit || null,
    city_name: city.replace(/\./g, ''),
    state_code: state,
    postal_code: zip,
    plus_four_postal_code: plus || null,
    country_code: 'US',
    route_number: null,
  }
}
function report($, id, year) {
  const one = (selector) => {
    const elements = $(selector)
    if (elements.length !== 1) throw Error('Missing or duplicate ' + selector)
    return clean(elements.text())
  }
  const own = (key) => one('[id$="OwnLeg_lab' + key + '"]')
  if (
    one('[id$="contentHeaderCenter"]') !== 'ST. LOUIS COUNTY, MISSOURI' ||
    one('title') !== 'PRINT ALL: ' + id + ' - ' + year ||
    own('LocatorNum') !== id ||
    own('TaxYear') !== year ||
    !/^20\d{2}$/.test(year) ||
    $('form').attr('action') !== 'PrintAll.aspx?LocatorNum=' + id ||
    $('.CatDataSubTitle').length < 3
  )
    throw invalidSourceRecord;
  $('.CatDataSubTitle').each((_, el) => {
    const title = clean($(el).text())
    if (
      ![id, id + ' - ' + year, id + ' - ALL AVAILABLE YEARS', id + ' - ' + year + ' - CARD 1'].includes(
        title,
      )
    )
      throw invalidSourceRecord;
  })
  const line = one('h4.text-center')
  $('br').replaceWith(', ')
  if (own('TaxAddr') !== line) throw Error('Conflicting situs in report')
  const site = address(line)
  const municipality = own('CityName')
  if (
    site.state_code !== 'MO' ||
    !/^63[01]\d{2}$/.test(site.postal_code) ||
    /^(?:CITY OF )?(ST\.?|SAINT) LOUIS(?: CITY)?$/.test(municipality)
  )
    throw invalidSourceRecord;
  site.county_name = 'St. Louis'
  if (municipality && municipality !== 'UNINCORPORATED' && !/UNKNOWN|NONE|N\/A/.test(municipality))
    site.municipality_name = municipality
  return { site, own, line }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const q = req?.multiValueQueryString
  const id = locator(q?.LocatorNum?.[0])
  if (
    captures.length !== 1 ||
    captures[0].name !== 'report' ||
    req.method !== 'POST' ||
    req.url !== base + 'PrintAll.aspx' ||
    q.LocatorNum.length !== 1 ||
    Object.keys(q).length !== 1 ||
    req.headers?.['content-type'] !== 'application/x-www-form-urlencoded'
  )
    throw invalidSourceRecord;
  const body =
    /^hidLocatorNum=([A-Z0-9]+)&hidELN=[^&]+&hidTaxYear=(\d{4})&hidCardNum=1&hidINL=(?:True|False)&hidISL=(?:True|False)&hidICL=(?:True|False)&hidINC=(?:True|False)&hidINY=(?:True|False)$/.exec(
      req.body,
    )
  if (!body || body[1] !== id) throw invalidSourceRecord;
  const year = body[2]
  const $ = cheerio.load(await readCapture('report'))
  const { site, own } = report($, id, year)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.report,
  )
  async function emit(type, values, name = type) {
    await writeJson(name, values)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  async function attach(type, value, key = type) {
    await emit(type, value, key)
    await link('property_has_' + type, 'property', key)
  }
  const dwelling = (key) => clean($('[id$="DwellingDataRes_lab' + key + '"]').text())
  const built = Number(dwelling('YearBuilt'))
  const units = Number(dwelling('LivingUnits'))
  if (
    (built && (!Number.isInteger(built) || built < 1700 || built > Number(year) + 1)) ||
    (units && (!Number.isInteger(units) || units < 0))
  )
    throw invalidSourceRecord;
  const usage = clean($('#asmt-year-' + year + ' td[data-title="Property Class"]').text())
  await emit('property', {
    property_type: 'LandParcel',
    parcel_identifier: id,
    property_legal_description_text: own('LegalDesc') || null,
    subdivision: own('SubdivisionName') || undefined,
    property_usage_type: {
      RESIDENTIAL: 'Residential',
      COMMERCIAL: 'Commercial',
      AGRICULTURAL: 'Agricultural',
    }[usage],
    number_of_units: units || undefined,
    property_structure_built_year: built || undefined,
    build_status: built ? 'Improved' : undefined,
  })
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  if (own('LotNum') || own('BlockNum'))
    await attach('location', {
      township: null,
      section: null,
      range: null,
      block: own('BlockNum') || null,
      lot: own('LotNum') || null,
    })
  const file = {
    name: 'St. Louis County real estate report ' + id + ' (' + year + ')',
    original_url: input.captures.sourceUrl,
  }
  await attach('file', file)
  function amount(text) {
    if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d\d)?$/.test(text)) throw Error('Invalid monetary amount')
    const n = Number(text.replace(/,/g, ''))
    if (!Number.isSafeInteger(Math.round(100 * n))) throw Error('Unsupported amount')
    return n
  }
  const cells = (el, selector) =>
    $(el)
      .find(selector)
      .toArray()
      .map((c) => clean($(c).text()))

  const years = new Set()
  const tables = $('#AssessmentValues table[id^="asmt-year-"]').toArray()
  const labels = cells('#AssessmentValues', '.year-title')
  if (!tables.length || tables.length !== labels.length) throw Error('Incomplete assessment history')
  for (const [i, table] of tables.entries()) {
    const y = labels[i]
    if (
      !/^\d{4}$/.test(y) ||
      Number(y) < 1900 ||
      Number(y) > Number(year) ||
      years.has(y) ||
      $(table).attr('id') !== 'asmt-year-' + y
    )
      throw invalidSourceRecord;
    years.add(y)
    const rows = $(table).find('tbody tr')
    if (
      rows.length !== 1 ||
      cells(table, 'thead th').join('|') !==
        'PROPERTY CLASS|APPRAISED LAND|APPRAISED IMPROVEMENTS|APPRAISED TOTAL|ASSESSED LAND|ASSESSED IMPROVEMENTS|ASSESSED TOTAL'
    )
      throw invalidSourceRecord;
    const row = cells(table, 'tbody td')
    if (row.length !== 7 || !row[0]) throw invalidSourceRecord;
    const [land, improvements, market, assessedLand, assessedImprovements, assessed] = row
      .slice(1)
      .map(amount)
    if (land + improvements !== market || assessedLand + assessedImprovements !== assessed)
      throw Error('Assessment components conflict with total')
    const name = 'tax_' + y
    await attach(
      'tax',
      {
        tax_year: Number(y),
        property_land_amount: land,
        property_building_amount: improvements,
        property_market_value_amount: market,
        property_assessed_value_amount: assessed,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      name,
    )
  }
  if (!years.has(year)) throw invalidSourceRecord;

  const table = $('#divSalesData table')
  const sales = table.find('tbody tr').toArray()
  if (
    table.length !== 1 ||
    !sales.length ||
    cells(table[0], 'thead th').join('|').replace(/\?/g, '') !==
      'SALE DATE|SALE PRICE|SALE TYPE|SALE VALIDITY CODE - NAME|BOOK - PAGE'
  )
    throw invalidSourceRecord;
  const seen = new Set()
  for (const [idx, row] of sales.entries()) {
    const values = cells(row, 'td')
    const [date, price, kind, validity, reference] = values
    const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date)
    if (values.length !== 5 || !m || !/^\$/.test(price)) throw invalidSourceRecord;
    const iso = m[3] + '-' + m[1] + '-' + m[2]
    if (
      m[3] < '1900' ||
      new Date(iso).toISOString().slice(0, 10) !== iso ||
      Date.parse(iso) > Date.now()
    )
      throw invalidSourceRecord;
    const deed = /^(\d+)\s*-\s*(\d+)$/.exec(reference)
    if (reference && reference !== '-' && !deed) throw invalidSourceRecord;
    const key = deed ? deed[1] + '/' + deed[2] : iso
    if (seen.has(key)) throw Error('Duplicate or conflicting transfer')
    seen.add(key)
    const name = 'sales_history_' + (idx + 1)
    const value = amount(price.slice(1))
    await emit(
      'sales_history',
      { ownership_transfer_date: iso, purchase_price_amount: value || undefined },
      name,
    )
    if (true || idx === 0) await link('property_has_sales_history', 'property', name)

    if (deed) {
      const key = 'deed_' + (idx + 1)
      await emit('deed', { book: deed[1], page: deed[2] }, key)
      await link('sales_history_has_deed', name, key)
      await link('deed_has_file', key, 'file')
    }
  }
  const emptyLayout = {
    space_type: null,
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
  const emptyUtility = {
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
  const emptyStructure = {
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
  const emptyLot = {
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
  await attach('parcel', { parcel_identifier: id })
  // The ownership section may identify a deed even when none of the sales has a book/page.
  // Preserve it independently, never pair it to a sale by date proximity or row order.
  const current = /^BOOK:\s*(\d+)\s*PAGE:\s*(\d+)$/.exec(own('DeedBookPage'))
  const instrument = own('RecordersDateDaily')
  if (current && !seen.has(current[1] + '/' + current[2])) {
    await emit(
      'deed',
      {
        book: current[1],
        page: current[2],
        instrument_number: /^\d+$/.test(instrument) ? instrument : undefined,
        deed_type: { WD: 'Warranty Deed', QCD: 'Quitclaim Deed' }[own('DeedType')],
      },
      'deed_current',
    )
    await link('deed_has_file', 'deed_current', 'file')
  }
  for (const [i, [title, category]] of [
    ['St. Louis County', 'County'],
    [own('SchoolDistrict'), 'School District'],
  ].entries()) {
    if (!title) continue
    const key = 'tax_jurisdiction_' + i
    await emit('tax_jurisdiction', { jurisdiction_name: title, jurisdiction_type: category }, key)
    await link('tax_has_tax_jurisdiction', 'tax_' + year, key)
  }
  const owner = own('OwnerName')
  const owners = []
  const asName = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
  function person(last, first, middle) {
    owners.push([
      'person',
      {
        last_name: asName(last),
        first_name: asName(first),
        middle_name: asName(middle),
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ])
  }
  if (/^[A-Z0-9 .'-]+ (LLC|INC|CORP|CORPORATION|LTD|LP)\.?$/.test(owner))
    owners.push(['company', { name: owner, sunbiz_document_number: null }])
  else if (
    !/\b(ESTATE|TRUST|TRUSTEE|TRS|ET AL|AND|UNKNOWN|WITHHELD|BANK|CITY|COUNTY|CHURCH|SCHOOL|HOMES|COMPANY|PROPERTIES|INVESTMENTS|ASSOCIATION|PARTNERS|FOUNDATION|GROUP|HOLDINGS|ENTERPRISES|JR|SR|II|III)\b/.test(
      owner,
    )
  ) {
    const individual = /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]))?$/.exec(owner)
    const joint = /^([A-Z]{2,}) ([A-Z]{2,}) ([A-Z]{2,}) H\/W$/.exec(owner)
    if (individual) person(individual[1], individual[2], individual[3])
    if (joint) {
      person(joint[1], joint[2])
      person(joint[1], joint[3])
    }
  }
  let mailKey
  const mail = own('MailAddr')
  if (mail === 'SAME AS THE TAXING ADDRESS.') mailKey = 'normalized_address'
  else if (mail && owners.length) {
    let value
    try {
      value = address(mail)
    } catch {
      /* Preserve ambiguous mail in the report only. */
    }
    if (value) {
      mailKey = 'normalized_address_mail'
      await emit('normalized_address', value, mailKey)
    }
  }
  for (const [i, [type, value]] of owners.entries()) {
    const key = type + '_' + (i + 1)
    await emit(type, value, key)
    await link(type + '_has_property', key, 'property')
    if (mailKey) await link(type + '_has_mailing_address', key, mailKey)
  }
  // The county glossary orders the sides front/back - right/left in feet.
  const dims = /^(\d+)\s*\/\s*(\d*)\s*-\s*(\d+)\s*\/\s*(\d*)$/.exec(own('LotDimensions'))
  function dimension(a, b) {
    return Number(a) && (!b || Number(a) === Number(b)) ? Number(a) : null
  }
  const width = dims && dimension(dims[1], dims[2])
  const length = dims && dimension(dims[3], dims[4])
  const acres = Number(own('Acres'))
  const paving = $('#divObyData tbody tr')
    .toArray()
    .map((row) => cells(row, 'td'))
    .filter((row) => /^PAVING /.test(row[0]))
  if (width || length || acres > 0 || paving.length) {
    await attach('lot', {
      ...emptyLot,
      lot_width_feet: width,
      lot_length_feet: length,
      lot_size_acre: acres > 0 ? acres : undefined,
      lot_type:
        acres > 0
          ? acres > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre'
          : null,
      paving_area_sqft: paving.length ? paving.reduce((sum, row) => sum + amount(row[3]), 0) : undefined,
    })
  }
  if (!built) return
  function area(key) {
    const text = dwelling(key)
    if (!text) return undefined
    if (!/^[\d,]+ FT2$/.test(text)) throw Error('Unexpected area units')
    return amount(text.slice(0, -4))
  }
  const ground = area('MGFA'),
    living = area('TotLivingArea')
  if (ground && living && ground > living) throw Error('Inconsistent living areas')
  await attach('structure', {
    ...emptyStructure,
    number_of_stories: Number(dwelling('NumStories')) || undefined,
    architectural_style_type:
      { RANCH: 'Ranch', CONTEMPORARY: 'Contemporary', COLONIAL: 'Colonial', TUDOR: 'Tudor' }[
        dwelling('Style')
      ] || null,
    foundation_type:
      {
        FULL: 'Full Basement',
        PARTIAL: 'Partial Basement',
        SLAB: 'Slab on Grade',
        CRAWL: 'Crawl Space',
      }[dwelling('Basement')] || null,
    finished_base_area: ground,
    finished_basement_area: area('FinBsmtArea'),
  })
  const central = dwelling('Heat') === 'CENTRAL WITH AC'
  await attach('utility', {
    ...emptyUtility,
    plumbing_fixture_count: Number(dwelling('TotFixtures')) || undefined,
    heating_system_type: central ? 'Central' : null,
    cooling_system_type: central ? 'CentralAir' : null,
    heating_fuel_type: { ELECTRIC: 'Electric', OIL: 'Oil', PROPANE: 'Propane', SOLAR: 'Solar' }[
      dwelling('FuelType')
    ],
  })
  // Only finished living space and its counted interior rooms, never ancillary sketch areas.
  let seq = 0
  async function room(type, index, extra = {}) {
    const key = 'layout_' + ++seq
    await attach(
      'layout',
      {
        ...emptyLayout,
        space_type: type,
        space_type_index: String(index),
        is_finished: true,
        is_exterior: false,
        ...extra,
      },
      key,
    )
    return key
  }
  if (living) {
    const home = await room('Living Area', 1, {
      livable_area_sq_ft: living,
      size_square_feet: living,
      built_year: built,
    })
    await link('layout_has_structure', home, 'structure')
    await link('layout_has_utility', home, 'utility')
    const baths = /^(\d+)\s*\/\s*(\d+)$/.exec(dwelling('TotBaths'))
    const beds = dwelling('TotBedRooms')
    if (!baths || !/^\d+$/.test(beds)) throw Error('Invalid room counts')
    for (const [type, n] of [
      ['Bedroom', beds],
      ['Full Bathroom', baths[1]],
      ['Half Bathroom / Powder Room', baths[2]],
    ]) {
      if (Number(n) > 100) throw Error('Ambiguous dwelling counts')
      for (let i = 1; i <= Number(n); i++) await link('layout_has_layout', home, await room(type, i))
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
