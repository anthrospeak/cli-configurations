import { load } from 'cheerio'
// Delaware County Board of Assessment, PA, iasWorld Public Access.
// Own use only. The county prohibits sale of its data.
const url = 'http://delcorealestate.co.delaware.pa.us/pt/Datalets/Datalet.aspx'
const query = (pin, mode) => ({ mode: [mode], UseSearch: ['no'], pin: [pin] })
const valid = (pin) => typeof pin === 'string' && /^\d{11}$/.test(pin) && !/^(?:0+|9+)$/.test(pin)
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|NO NAME|NO STREET|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TBA|TEST|NA|ADDRESS|UNAVAILABLE|UNDEFINED|WITHHELD|REDACTED|BOX|LOT|BLDG|AND)\b/
function site(line, municipality, legal) {
  const match =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (!match || invalid.test(line) || invalid.test(municipality) || /^0+$/.test(match[3]))
    throw Error('Missing or invalid situs')
  const unit = match[3] || null
  const legalUnits = [...legal.toUpperCase().matchAll(/\b(?:UNIT|APT|STE|SUITE)\s*#?\s*([A-Z0-9-]+)\b/g)]
  if (
    legalUnits.some((m) => m[1] !== unit) ||
    (!unit && /\b(?:CONDO|CONDOMINIUM|UNIT|APT|SUITE)\b/i.test(legal))
  )
    throw invalidSourceRecord;
  const words = match[2].split(' ')
  const direction = /^(N|S|W|E|NE|NW|SE|SW)$/
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      ROAD: 'Rd',
      STREET: 'St',
      TERR: 'Ter',
      TE: 'Ter',
      LA: 'Ln',
      LANE: 'Ln',
      DRIVE: 'Dr',
      COURT: 'Ct',
      CIRCLE: 'Cir',
    }[last] ||
    'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Rdg'
      .split(' ')
      .find((x) => x.toUpperCase() === last)
  const pre = direction.test(words[0]) ? words.shift() : null
  if (
    !suffix ||
    !words.length ||
    words.some((w) => direction.test(w) || !/[A-Z]/.test(w) || /^(APT|UNIT|STE|SUITE|N-A)$/.test(w))
  )
    throw invalidSourceRecord;
  return {
    street_number: match[1],
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    route_number: null,
    municipality_name: municipality,
    county_name: 'Delaware',
    state_code: 'PA',
    country_code: 'US',
    // Locality and ZIP on the owner panels are mailing fields.
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function rows($, id) {
  const t = $('table[id="' + id + '"]')
  if (t.length !== 1) throw Error('Missing or duplicated table ' + id)
  return t
    .find('tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .children('td,th')
        .toArray()
        .map((cell) => clean($(cell).text())),
    )
    .filter((row) => row.some(Boolean))
}
function fields($, id) {
  const out = Object.create(null)
  let last
  for (const row of rows($, id)) {
    const [key, value] = row
    if (row.length !== 2 || Object.hasOwn(out, key)) throw invalidSourceRecord;
    if (!key) {
      if (last !== 'Legal Description:') throw Error('Unexpected continuation in ' + id)
      out[last] = clean(out[last] + ' ' + value)
    } else {
      out[key] = value
      last = key
    }
  }
  return out
}
function identify($, pin, mode, previous) {
  function read(selector, attr) {
    const el = $(selector)
    if (el.length !== 1) throw Error('Missing or duplicate ' + selector)
    return attr ? el.attr(attr) : clean(el.text())
  }
  const hidden = (k) => read('#hd' + k, 'value')
  const year = hidden('TaxYear'),
    line = read('h1 td.DataletHeaderBottom[align=right]').toUpperCase()
  if (
    !valid(pin) ||
    hidden('Pin') !== pin ||
    hidden('XPin') !== pin ||
    hidden('Mode') !== mode.toUpperCase() ||
    hidden('Jur') !== '023' ||
    hidden('Card') !== '1' ||
    !/^20\d\d$/.test(year) ||
    +year > new Date().getUTCFullYear() + 1 ||
    read('h1 td.DataletHeaderTop[align=left]') !== 'PARID: ' + pin ||
    read('h1 td.DataletHeaderTop[align=right]') !== 'PROPERTY LOCATION:' ||
    $('a.NavArrows[title="next page"]').length
  )
    throw invalidSourceRecord;
  if (previous) {
    if (line !== previous.line || year !== previous.year) throw invalidSourceRecord;
    return previous
  }
  const parcel = fields($, 'Parcel'),
    legal = parcel['Legal Description:'] || ''
  const district = /^(\d{2}) ([A-Z][A-Z .'-]+)$/.exec(parcel['Municipality:'])
  if (
    !district ||
    district[1] !== pin.slice(0, 2) ||
    !parcel['Map Number:']?.startsWith(district[1] + '-') ||
    !parcel['Property Type:'] ||
    line !== parcel['Site Location:']?.toUpperCase()
  )
    throw invalidSourceRecord;
  return { year, line, parcel, legal, address: site(line, district[2], legal) }
}

const modes = ['profileall_pub', 'residential']
const blankLayout = {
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
const blankStructure = {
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
const blankLot = {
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
const blankUtility = {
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
function numeric(v, max = 100) {
  if (!/^\d+$/.test(v) || +v > max) throw Error('Unexpected residential count')
  return +v
}
function label(v) {
  return clean(v).replace(/^\d+ - /, '')
}
function dwelling($, year, property) {
  if (!$('table[id="Residential"]').length) {
    if (
      property.property_usage_type === 'Residential' ||
      !clean($('body').text()).includes('-- No Data --')
    )
      throw Error('Missing residential card')
    return null
  }
  const h = fields($, 'Residential')
  if (h.Card !== '1' || property.property_usage_type !== 'Residential')
    throw Error('Ambiguous dwelling or use')
  const built = /^(\d{4})?\s*\/\s*(?:\d{4})?$/.exec(h['Year Built / Effective Year'])
  if (!built || (built[1] && (+built[1] < 1600 || built[1] > year)))
    throw invalidSourceRecord;
  if (built[1]) property.property_structure_built_year = +built[1]
  property.build_status = 'Improved'
  if (h['Living Units']) {
    const units = numeric(h['Living Units'], 9999)
    if (units) property.number_of_units = units
    if (units > 0 && units < 5)
      property.number_of_units_type = ['', 'One', 'Two', 'Three', 'Four'][units]
    if (units === 1) property.property_type = 'SingleFamily'
  }
  const s = { ...blankStructure },
    u = { ...blankUtility }
  const style = label(h.Style)
  if (style === 'TWIN') {
    s.attachment_type = 'SemiDetached'
    if (property.number_of_units === 1) property.structure_form = 'SingleFamilySemiDetached'
  }
  const architecture = [
    'Colonial',
    'Ranch',
    'Tudor',
    'Victorian',
    'Contemporary',
    'Farmhouse',
    'Craftsman',
  ].find((x) => x.toUpperCase() === style)
  if (architecture) s.architectural_style_type = architecture
  s.exterior_wall_material_primary =
    {
      BRICK: 'Brick',
      STUCCO: 'Stucco',
      'NATURAL STONE': 'Natural Stone',
      'VINYL SIDING': 'Vinyl Siding',
      'WOOD SIDING': 'Wood Siding',
      'CONCRETE BLOCK': 'Concrete Block',
    }[label(h['Exterior Wall'])] || null
  s.foundation_type =
    {
      FULL: 'Full Basement',
      PART: 'Partial Basement',
      PARTIAL: 'Partial Basement',
      CRAWL: 'Crawl Space',
    }[label(h.Basement)] || null
  if (h['Finished Bsmt Area']) s.finished_basement_area = numeric(h['Finished Bsmt Area'], 1000000)
  const stories = h['Number of Stories']
  if (stories) {
    if (!/^\d{1,2}(?:\.\d+)?$/.test(stories) || +stories === 0) throw Error('Invalid story count')
    s.number_of_stories = +stories
  }
  const heat = label(h.Heating)
  if (/^CENTRAL\b/.test(heat)) u.heating_system_type = 'Central'
  if (heat === 'CENTRAL W/AC') u.cooling_system_type = 'CentralAir'
  const fuel = label(h['Heating Fuel Type'])
  if (['OIL', 'ELECTRIC', 'NATURAL GAS', 'PROPANE'].includes(fuel))
    u.heating_fuel_type = {
      OIL: 'Oil',
      ELECTRIC: 'Electric',
      'NATURAL GAS': 'NaturalGas',
      PROPANE: 'Propane',
    }[fuel]
  if (label(h['Heating System']) === 'HEAT PUMP') u.heating_system_type = 'HeatPump'
  if (h['Total Fixtures']) u.plumbing_fixture_count = numeric(h['Total Fixtures'], 999)
  const spaces = []
  // Only the finished portion is measured. Do not count the entire
  // basement footprint as finished or include it in above-grade area.
  if (s.finished_basement_area > 0)
    spaces.push({
      space_type: 'Basement',
      space_type_index: '1',
      is_finished: true,
      size_square_feet: s.finished_basement_area,
    })
  for (const [field, type] of [
    ['Bed Rooms', 'Bedroom'],
    ['Full Baths', 'Full Bathroom'],
    ['Half Baths', 'Half Bathroom / Powder Room'],
  ]) {
    const n = h[field] ? numeric(h[field]) : 0
    for (let i = 1; i <= n; i++)
      spaces.push({ space_type: type, space_type_index: String(i), is_finished: true })
  }
  const attic = label(h['Attic Code'])
  if (['UNFINISHED', 'FINISHED'].includes(attic))
    spaces.push({ space_type: 'Attic', space_type_index: '1', is_finished: attic === 'FINISHED' })
  let acres
  if (h.Acres) {
    if (!/^\d*\.?\d+$/.test(h.Acres) || !Number.isFinite(+h.Acres)) throw Error('Invalid acreage')
    acres = +h.Acres
  }
  return { s, u, spaces, acres }
}
// The Owner History grid has one sale price per transfer. No allocation is
// available for a combined conveyance. Preserve nominal transfers and dates.
function transfers($, record) {
  const [head, ...history] = rows($, 'Owner History')
  if (head?.join('|') !== 'Owner|Book|Page|Sale Date|Sale Price')
    throw invalidSourceRecord;
  const sales = [],
    seen = new Set()
  const combined =
    /\b(?:MULTI(?:PLE)?[- ]?(?:LOT|PARCEL|FOLIO)S?|(?:TWO|THREE|[2-9]|[1-9]\d+) (?:TAX )?(?:PARCEL|FOLIO|LOT)S?|ET AL PARCELS?|BULK|PACKAGE|COMBINED|VARIOUS|PARCELS|FOLIOS|LOTS|UNALLOCATED|AGGREGATE|BUNDLE|GROUP SALE|TOTAL CONSIDERATION|OTHER PARCEL|ADDITIONAL PARCEL|INCLUDES PARCEL|SOLD WITH|TOGETHER WITH)\b/i
  for (const row of history) {
    const [owner, book, page, date, price] = row
    if (row.length !== 5) throw invalidSourceRecord;
    if (date === '01-01-1900' && [book, page, price].every((x) => /^0*$/.test(x))) continue
    if (!/^\d\d-\d\d-\d{4}$/.test(date) || !/^\d*$/.test(price) || !Number.isSafeInteger(+price))
      throw invalidSourceRecord;
    const [m, d, y] = date.split('-'),
      day = y + '-' + m + '-' + d
    if (
      +y < 1800 ||
      ['1899-12-30', '1900-01-01', '1970-01-01'].includes(day) ||
      Date.parse(day) > Date.now() ||
      new Date(day).toISOString().slice(0, 10) !== day ||
      (sales.length && sales.at(-1).facts.ownership_transfer_date < day)
    )
      throw invalidSourceRecord;
    const deed = {}
    for (const [field, value] of Object.entries({ book, page })) {
      if (!/^[A-Z0-9.-]*$/i.test(value)) throw Error('Malformed deed reference')
      if (value && !/^0+$/.test(value)) deed[field] = value
    }
    if (deed.book && deed.page) {
      const ref = book + '/' + page
      if (seen.has(ref)) throw Error('Repeated or conflicting deed')
      seen.add(ref)
    }
    const facts = { ownership_transfer_date: day }
    if (
      +price > 0 &&
      !combined.test(
        [record.legal, record.parcel['Additional Info:'], record.parcel['Map Number:'], owner].join(' '),
      )
    )
      facts.purchase_price_amount = +price
    sales.push({ facts, deed })
  }
  return sales
}
function amount(text) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(text)) throw Error('Invalid tax amount')
  const n = Number(text.replace(/[$,]/g, ''))
  if (!Number.isFinite(n) || n > Number.MAX_SAFE_INTEGER / 100) throw Error('Out of range tax amount')
  return n
}
function taxes($, { year, parcel }) {
  const [head, ...assessments] = rows($, 'Original Current Year Assessment')
  if (
    head?.join('|') !==
      'Type of Assessment|Assessment Value|Assessment Date|Reason for Change|Comment' ||
    assessments.length !== 1 ||
    assessments[0].length !== 5 ||
    assessments[0][0].replace(/\s/g, '') !== parcel['Property Type:'].replace(/\s/g, '')
  )
    throw invalidSourceRecord;
  const assessment = amount(assessments[0][1])
  const [labels, ...bills] = rows($, 'County Tax Receivable')
  if (
    labels?.join('|') !==
    'Tax Year|Billing Year|Billing Period|Billing Date|Face Amount Due|Discount Posted|Penalty Posted|Fees Posted|Payment Posted|Balance|Pay Date|Type'
  )
    throw invalidSourceRecord;
  // The portal lists interim charges separately. Add only distinct bill
  // periods within a tax year. Assessments describe values, never charges.
  const byYear = new Map()
  let interim = false
  for (const row of bills) {
    const [y, billed, period, date, face] = row
    if (
      row.length !== 12 ||
      !/^\d{4}$/.test(y) ||
      +y < 1901 ||
      y > year ||
      billed !== y ||
      !['Original', 'Interim'].includes(period) ||
      byYear.get(y)?.has(period) ||
      !/^\d\d\/\d\d\/\d{4}$/.test(date) ||
      date.slice(-4) !== billed
    )
      throw invalidSourceRecord;
    const iso = y + '-' + date.slice(0, 2) + '-' + date.slice(3, 5)
    if (new Date(iso).toISOString().slice(0, 10) !== iso) throw invalidSourceRecord;
    if (!byYear.has(y)) byYear.set(y, new Map())
    byYear.get(y).set(period, { date: iso, cents: Math.round(amount(face) * 100) })
    if (y === year && period === 'Interim') interim = true
  }
  const interimTable = 'Current Year Interim Assessment(s)'
  if ($('table[id="' + interimTable + '"]').length) {
    const [labels, ...values] = rows($, interimTable)
    if (
      labels.join('|') !== head.join('|') ||
      values.length !== 1 ||
      values[0].length !== 5 ||
      values[0][0] !== assessments[0][0] ||
      amount(values[0][1]) !== assessment
    )
      throw invalidSourceRecord;
  } else if (interim) throw Error('Missing current interim assessment')
  if (!byYear.has(year)) throw invalidSourceRecord;
  return Array.from(byYear, ([y, periods]) => {
    const original = periods.get('Original'),
      extra = periods.get('Interim')
    if (!original || (extra && extra.date <= original.date))
      throw invalidSourceRecord;
    const cents = original.cents + (extra?.cents || 0)
    if (!Number.isSafeInteger(cents)) throw Error('Invalid annual amount')
    return {
      tax_year: +y,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_assessed_value_amount: y === year ? assessment : undefined,
      yearly_tax_amount: cents / 100,
    }
  })
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const pin = captures.find((c) => c.name === 'profileall-pub')?.request?.multiValueQueryString?.pin?.[0]
  if (!valid(pin) || captures.length !== modes.length) throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, facts, key = type, mode = 'profileall_pub') {
    await writeJson(key, facts)
    await link(type + '_has_source_http_request', key, 'source_http_request_' + mode)
  }
  async function attach(type, facts, key = type, mode) {
    await emit(type, facts, key, mode)
    await link('property_has_' + (type === 'normalized_address' ? 'address' : type), 'property', key)
  }
  const pages = {}
  let record
  for (const mode of modes) {
    const name = mode.replaceAll('_', '-')
    const req = captures.find((c) => c.name === name)?.request
    const expected = query(pin, mode),
      q = req?.multiValueQueryString
    if (
      req?.url !== url ||
      req.method !== 'GET' ||
      Object.keys(req).length !== 3 ||
      Object.keys(q || {}).length !== 3 ||
      Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
    )
      throw Error('Unexpected Delaware parcel request')
    const $ = load(await readCapture(name))
    pages[mode] = $
    record = identify($, pin, mode, record)
    const source = 'source_http_request_' + mode
    await writeJson(source, req)
    await link('source_http_request_has_source_document', source, input.capture_documents[name])
    await emit(
      'file',
      {
        name: 'Delaware County PA ' + pin + ' ' + mode,
        original_url: url + '?mode=' + mode + '&UseSearch=no&pin=' + pin,
      },
      'file_' + mode,
      mode,
    )
  }
  const { parcel, legal, address, year } = record
  const property = {
    parcel_identifier: pin,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  const usage = /^\d+ - (?:Taxable |Exempt )?(Residential|Commercial|Industrial|Agricultural)$/i.exec(
    parcel['Property Type:'],
  )
  if (usage) property.property_usage_type = usage[1][0].toUpperCase() + usage[1].slice(1).toLowerCase()
  const home = dwelling(pages.residential, year, property)

  await emit('property', property)
  for (const mode of modes) await link('property_has_file', 'property', 'file_' + mode)
  await attach('parcel', { parcel_identifier: pin })
  if (home) {
    const { s, u, spaces, acres } = home
    await link('property_has_source_http_request', 'property', 'source_http_request_residential')
    if (acres)
      await attach(
        'lot',
        {
          ...blankLot,
          lot_size_acre: acres,
          lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
          lot_area_sqft: Math.round(acres * 43560) || null,
        },
        'lot',
        'residential',
      )
    const structure = Object.values(s).some((v) => v != null),
      utility = Object.values(u).some((v) => v != null)
    if (structure) await attach('structure', s, 'structure', 'residential')
    if (utility) await attach('utility', u, 'utility', 'residential')
    if (spaces.some((v) => v.is_finished)) {
      await attach(
        'layout',
        {
          ...blankLayout,
          space_type: 'Building',
          space_type_index: '1',
          is_finished: true,
          is_exterior: false,
          built_year: property.property_structure_built_year,
        },
        'layout',
        'residential',
      )
      if (structure) await link('layout_has_structure', 'layout', 'structure')
      if (utility) await link('layout_has_utility', 'layout', 'utility')
      for (const [i, room] of spaces.entries()) {
        const key = 'layout_' + (i + 1)
        await emit('layout', { ...blankLayout, ...room, is_exterior: false }, key, 'residential')
        await link('layout_has_layout', 'layout', key)
      }
    }
  }

  await attach('normalized_address', address)
  await attach('location', { township: null, range: null, section: null, block: null })
  const profile = pages.profileall_pub
  const sales = transfers(profile, record)
  for (const [i, { facts, deed }] of sales.entries()) {
    const key = 'sales_history_' + (i + 1)
    await emit('sales_history', facts, key)
    await link('property_has_sales_history', 'property', key)
    if (Object.keys(deed).length) {
      const id = 'deed_' + (i + 1)
      await emit('deed', deed, id)
      await link('sales_history_has_deed', key, id)
      await link('deed_has_file', id, 'file_profileall_pub')
    }
  }
  const bills = taxes(profile, record)
  for (const bill of bills) await attach('tax', bill, 'tax_' + bill.tax_year)
  const homestead = parcel['Homestead Status - Current School Bill Cycle:'] === 'Yes'
  if (homestead) await emit('tax_exemption', { tax_year: +year, exemption_type: 'Homestead' })
  const school = /^S\d+ - (.+)$/.exec(parcel['School District'])
  if (!school || invalid.test(school[1])) throw Error('Missing school district')
  for (const [category, label] of [
    ['County', 'Delaware County'],
    ['Municipal', address.municipality_name],
    ['School District', school[1]],
  ]) {
    const key = 'tax_jurisdiction_' + category.split(' ')[0].toLowerCase()
    await emit('tax_jurisdiction', { jurisdiction_type: category, jurisdiction_name: label }, key)
    for (const b of bills)
      if (category === 'County' || b.tax_year === +year)
        await link('tax_has_tax_jurisdiction', 'tax_' + b.tax_year, key)
    if (category === 'School District' && homestead)
      await link('tax_jurisdiction_has_tax_exemption', key, 'tax_exemption')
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
