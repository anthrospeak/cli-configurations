import * as cheerio from 'cheerio'
// Montgomery County, Pennsylvania. Personal noncommercial use only.
// https://propertyrecords.montcopa.org/pt/Forms/HtmlFrame.aspx?mode=content/search/disclaimers/SearchDisclaimer.htm
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function check(ok, why) {
  if (!ok) throw Error(why)
}
function validate(id) {
  check(
    typeof id === 'string' && /^(?!00|99)\d{12}$/.test(id),
    'Expected a 12-digit Montgomery parcel_id string',
  )
}
function address(line, zip = '') {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9][A-Z0-9 .'-]+?)(?: (?:APT |UNIT |STE |#)([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(
      line,
    )
  check(
    m &&
      !/^9{4,}/.test(m[1]) &&
      !/\b(?:NA|N A|UNK|UNKNOWN|NONE|NULL|UNNAMED|UNASSIGNED|NOT ASSIGNED|NOT AVAILABLE|UNAVAILABLE|NO NAME|NO STREET|MISSING|UNDEFINED|TBD|TBA|VACANT|VARIOUS|MULTIPLE|ADDRESS|REDACTED|TEST|WITHHELD|BOX|AND|OR|X+)\b/.test(
        line,
      ),
    'Invalid property location',
  )
  const [, number, road, unit] = m,
    words = road.split(' ')
  const dir = (x) => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(words.at(-1)) ? words.pop() : null
  const suffix =
    'Ave St Rd Dr Ct Cir Ln Way Ter Blvd Pl Sq Pike Hwy Pkwy Trl Aly Path Run Row Walk Plz Loop Xing Mews'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1))
  check(suffix, 'Unrecognized street suffix')
  words.pop()
  const pre = dir(words[0]) ? words.shift() : null
  const name = words.join(' ')
  check(
    /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|BLDG|STE|SUITE|LOT|RD|AVE|STREET|DR|LN|CT|\d+)\b/.test(name) &&
      !words.some(dir) &&
      !/^0+$/.test(unit),
    'Ambiguous street or unit',
  )
  check(!zip || /^1[89]\d{3}(?:-\d{4})?$/.test(zip), 'Invalid situs ZIP')
  return {
    country_code: 'US',
    state_code: 'PA',
    county_name: 'Montgomery',
    city_name: null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    route_number: null,
  }
}
const modes = ['profileall', 'lot', 'asmt_last', 'assess_hist', 'sale_hist', 'residential']
const url = 'https://propertyrecords.montcopa.org/pt/datalets/datalet.aspx'
const query = (id, mode) => ({ mode: [mode], UseSearch: ['no'], pin: [id] })
function table($, name) {
  const t = $('table[id="' + name + '"]')
  check(t.length === 1, 'Missing or ambiguous ' + name)
  return t
}
function fields($, name) {
  const out = Object.create(null)
  table($, name)
    .find('tr')
    .each((_, r) => {
      const k = $(r).children('td.DataletSideHeading'),
        v = $(r).children('td.DataletData'),
        label = clean(k.text())
      if (!label && !clean($(r).text())) return
      check(
        k.length === 1 && v.length === 1 && label && (!(label in out) || label === 'Remarks'),
        'Unexpected ' + name + ' field ' + label,
      )
      out[label] = clean([out[label], v.text()].join(' '))
    })
  return out
}
function verify($, id, mode, profile) {
  validate(id)
  const get = (key) => {
    const node = $('input[id="' + key + '"]')
    check(node.length === 1, 'Missing or duplicate ' + key)
    return node.attr('value')
  }
  const year = get('hdTaxYear')
  check(
    /^20\d\d$/.test(year) &&
      clean($('title').text()) === 'Montgomery, Pennsylvania' &&
      clean($('td.DataletHeaderTop[align=left]').text()) === 'PARID: ' + id,
    'Conflicting Montgomery header',
  )
  for (const [key, v] of Object.entries({
    hdPin: id,
    hdXPin: id,
    hdJur: '046',
    hdXJur: '046',
    hdMode: mode.toUpperCase(),
    hdCard: '1',
  }))
    check(get(key) === v, 'Conflicting ' + key)
  const right = $('td.DataletHeaderBottom[align=right]'),
    line = clean(right.text())
  check(
    right.length === 1 &&
      !$('a.NavArrows[title="next page"]').length &&
      !/\b\d+ of \d+\b/.test(clean($('.holder').text())),
    'Ambiguous location or multiple cards',
  )
  const site = address(line)
  if (mode === 'profileall') {
    const p = fields($, 'Parcel')
    check(
      p.Parid === id.replace(/^(..)(..)(.....)(..)(.)$/, '$1-$2-$3-$4-$5') &&
        p['Property Location'] === line,
      'Conflicting parcel ID or situs',
    )
    check(
      p['Land Use Code'] === '1101' && p['Land Use Description'] === 'R - SINGLE FAMILY',
      'Expected single-family profile',
    )
    return { year, line, p, site }
  }
  check(year === profile.year && line === profile.line, 'Conflicting tax year or property location')
  return profile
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
function integer(s) {
  check(/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s), 'Invalid integer')
  const n = Number(String(s).replace(/,/g, ''))
  check(Number.isSafeInteger(n), 'Out-of-range integer')
  return n
}
function calendar(iso) {
  check(
    /^\d{4}-\d\d-\d\d$/.test(iso) &&
      iso > '1900-01-01' &&
      iso !== '1970-01-01' &&
      new Date(iso).toISOString().slice(0, 10) === iso &&
      Date.parse(iso) <= Date.now(),
    'Invalid sale date',
  )
  return iso
}
function singleParcel(text) {
  return !/\b(?:MULTI[ -]?(?:PLE[ -]?)?(?:PARCELS?|LOTS?)|(?:[2-9]|\d{2,}|TWO|THREE|FOUR|SEVERAL|OTHER|ADDITIONAL) PARCELS?|BULK|BUNDLE|ET AL PARCELS|PACKAGE SALE|WITH (?:PARCEL|PIN)|INCLUDES (?:PARCEL|PIN)|COMBINED SALE|PORTFOLIO)\b/i.test(
    text,
  )
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  async function add(type, key, data, ...sources) {
    await writeJson(key, data)
    for (const name of sources)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + name)
  }
  async function evidence(key, q) {
    const found = caps.filter((c) => c.name === key),
      req = found[0]?.request,
      actual = req?.multiValueQueryString
    check(
      found.length === 1 &&
        req?.url === url &&
        req.method === 'GET' &&
        Object.keys(req).length === 3 &&
        actual &&
        Object.keys(actual).length === Object.keys(q).length &&
        Object.keys(q).every((k) => JSON.stringify(actual[k]) === JSON.stringify(q[k])) &&
        input.capture_documents?.[key],
      'Unexpected request ' + key,
    )
    const source = 'source_http_request_' + key
    await writeJson(source, req)
    await link('source_http_request_has_source_document', source, input.capture_documents[key])
    const encoded = Object.entries(q)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'))
      .join('&')
    await add(
      'file',
      'file_' + key,
      { name: 'Montgomery PA ' + id + ' ' + key, original_url: url + '?' + encoded },
      key,
    )
  }
  const id = caps.find((c) => c.name === 'profileall')?.request?.multiValueQueryString?.pin?.[0]
  validate(id)
  const pages = {}
  let profile
  check(caps.length === modes.length, 'Incomplete or unexpected parcel records')
  for (const mode of modes) {
    const key = mode.replace('_', '')
    await evidence(key, query(id, mode))
    const $ = cheerio.load(await readCapture(key))
    profile = verify($, id, mode, profile)
    pages[key] = $
  }
  const { year, p, site } = profile
  const lot = fields(pages.lot, 'Lot Information')
  check(lot['Lot Size'] === p['Lot Size'] && lot['Lot #'] === p['Lot #'], 'Conflicting lot details')
  const legal = lot.Remarks,
    lotId = lot['Lot #'],
    block = null
  const source = 'profileall',
    propertySources = [source, 'lot']
  function grid($, name, header) {
    const rows = []
    table($, name)
      .find('tr')
      .each((_, row) => {
        const cells = $(row).children('td.DataletData, td.DataletTopHeading')
        if (!cells.length && !clean($(row).text())) return
        check(cells.length === header.split('|').length, 'Invalid ' + name + ' row')
        rows.push(cells.toArray().map((cell) => clean($(cell).text())))
      })
    check(rows.shift()?.join('|') === header && rows.length, 'Missing ' + name + ' records')
    return rows
  }
  check(
    [input.captures.request_identifier, input.parcel?.parcel_identifier].every(
      (v) => v == null || v === id,
    ),
    'Conflicting input identifiers',
  )
  check(
    !/\b(?:CONFIDENTIAL|NOT PROVIDED|ADDRESS UNKNOWN|PROTECTED)\b/.test(site.street_name),
    'Nonpublic or placeholder address',
  )
  check(
    !/\b(?:CONDO|CONDOMINIUM|UNIT|APT|SUITE)\b/i.test(legal) || site.unit_identifier,
    'Missing unit',
  )
  for (const m of legal.matchAll(/\b(?:UNIT|APT|SUITE)\s+(?:NO\.?\s*)?#?([A-Z0-9-]+)\b/g))
    check(m[1] === site.unit_identifier, 'Conflicting unit')
  const property = {
    parcel_identifier: id,
    property_type: 'SingleFamily',
    property_usage_type: 'Residential',
    property_legal_description_text: legal || null,
  }
  const dwelling = fields(pages.residential, 'Residential Card Summary')
  check(
    dwelling.Card === '1' &&
      dwelling['Land Use Code'] === p['Land Use Code'] &&
      !dwelling['Condo Level'] &&
      !dwelling['Condo/Townhouse Type'],
    'Unexpected residential card',
  )
  propertySources.push('residential')
  const built = integer(dwelling['Year Built']),
    units = integer(dwelling['Number of Living Units']),
    sqft = integer(dwelling['Square Feet of Living Area']),
    stories = Number(dwelling['Number of Stories']),
    buildingSource = 'residential'
  const [rooms, beds, baths, half] = dwelling['Total Rms/Bedrms/Baths/Half Baths']
    .split('/')
    .map((x) => (x ? integer(x) : 0))
  const basement = dwelling['Finished Basement Living Area']
  const size = /^([\d,]+) SF$/.exec(p['Lot Size'])
  check(size, 'Expected lot in square feet')
  const area = integer(size[1])
  const owners = [],
    mail = []
  table(pages.profileall, 'Owner')
    .find('tr')
    .each((_, tr) => {
      const k = clean(pages.profileall(tr).children('td.DataletSideHeading').text()),
        v = clean(pages.profileall(tr).children('td.DataletData').text())
      if (k === 'Name(s)' && v) owners.push(v)
      if (k === 'Mailing Address' && v) mail.push(v)
    })
  check(
    built > 1700 &&
      built <= new Date().getUTCFullYear() &&
      units === 1 &&
      sqft > 0 &&
      area > 0 &&
      stories > 0 &&
      stories <= 10 &&
      beds <= rooms &&
      Math.max(beds, baths, half) <= 40,
    'Unexpected dwelling',
  )
  Object.assign(property, {
    build_status: 'Improved',
    property_structure_built_year: built,
    number_of_units: units,
  })
  await add('parcel', 'parcel', { parcel_identifier: id }, source)
  await add('property', 'property', property, ...propertySources)
  await add('normalized_address', 'normalized_address', site, source)
  await link('property_has_address', 'property', 'normalized_address')
  {
    await add(
      'location',
      'location',
      { block: block || null, lot: lotId || null, township: null, range: null, section: null },
      ...propertySources,
    )
    await link('property_has_location', 'property', 'location')
  }
  await link('property_has_parcel', 'property', 'parcel')
  const lotFacts = {
    ...blankLot,
    lot_area_sqft: area,
    lot_size_acre: area / 43560,
    lot_type: area > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
  }
  await add('lot', 'lot', lotFacts, source, 'lot')
  await link('property_has_lot', 'property', 'lot')
  const structure = { ...blankStructure, number_of_stories: stories }
  if (Number(clean(basement)) > 0) structure.finished_basement_area = integer(basement)
  structure.architectural_style_type =
    {
      COLONIAL: 'Colonial',
      RANCH: 'Ranch',
      CONTEMPORARY: 'Contemporary',
      VICTORIAN: 'Victorian',
      TUDOR: 'Tudor',
    }[dwelling['Building Style']] || null
  structure.foundation_type =
    {
      FULL: 'Full Basement',
      PARTIAL: 'Partial Basement',
      PART: 'Partial Basement',
      'CRAWL SPACE': 'Crawl Space',
    }[dwelling.Basement] || null
  structure.exterior_wall_material_primary =
    { BRICK: 'Brick', STUCCO: 'Stucco', 'VINYL SIDING': 'Vinyl Siding' }[
      dwelling['Exterior Wall Material']
    ] || null
  const utility = { ...blankUtility }
  if (/^CENTRAL\b/.test(dwelling.Heating)) utility.heating_system_type = 'Central'
  if (dwelling.Heating === 'CENTRAL WITH A/C') utility.cooling_system_type = 'CentralAir'
  if (dwelling.System === 'HEAT PUMP') utility.heating_system_type = 'HeatPump'
  if (/ALL PUBLIC|PUBLIC WATER/.test(p.Utilities)) utility.water_source_type = 'Public'
  if (/SEPTIC/.test(p.Utilities)) utility.sewer_type = 'Septic'
  else if (/ALL PUBLIC|PUBLIC SEWER/.test(p.Utilities)) utility.sewer_type = 'Public'
  utility.heating_fuel_type =
    { OIL: 'Oil', ELECTRIC: 'Electric', 'NATURAL GAS': 'NaturalGas', PROPANE: 'Propane' }[
      dwelling['Fuel Type']
    ] || null
  if (dwelling['Fuel Type'] === 'GAS' && /ALL PUBLIC|\/GAS\//.test(p.Utilities))
    utility.heating_fuel_type = 'NaturalGas'
  if (Object.values(utility).some(Boolean)) {
    await add('utility', 'utility', utility, source, buildingSource)
    await link('property_has_utility', 'property', 'utility')
  }

  await add('structure', 'structure', structure, buildingSource)
  await link('property_has_structure', 'property', 'structure')
  async function space(key, space_type, index, extra = {}) {
    await add(
      'layout',
      key,
      {
        ...blankLayout,
        space_type,
        space_type_index: String(index),
        is_finished: true,
        is_exterior: false,
        ...extra,
      },
      buildingSource,
    )
    await link('property_has_layout', 'property', key)
    if (key === 'layout_building') await link('layout_has_structure', key, 'structure')
    else await link('layout_has_layout', 'layout_building', key)
  }
  await space('layout_building', 'Building', 1, { built_year: built, livable_area_sq_ft: sqft })
  for (const [kind, label, num] of [
    ['bed', 'Bedroom', beds],
    ['bath', 'Full Bathroom', baths],
    ['half', 'Half Bathroom / Powder Room', half],
  ]) {
    for (let j = 1; j <= num; j++) await space('layout_' + kind + '_' + j, label, j)
  }
  // Only explicit companies and simple surname-first people. Do not complete shared surnames.
  function party(value) {
    if (!value) return
    if (
      /\b(?:LLC|INC|CORP|LTD|LLP|LP|CORPORATION)\.?$/.test(value) &&
      !/[&/]|\b(?:TRUST|ET AL)\b/.test(value)
    )
      return ['company', { name: value, sunbiz_document_number: null }]
    const person = /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]))?$/.exec(value)
    if (
      !person ||
      /\b(?:TRUST|ESTATE|PROPERTIES|BANK|ASSOC|FUND|HOLDINGS|REALTY|ASSOCIATES|ET AL|PARTNERS|INVESTMENTS|UNKNOWN|COUNTY|TOWNSHIP|DISTRICT|HOMES|LLC|INC)\b/.test(
        value,
      )
    )
      return
    const title = (v) => v[0] + v.slice(1).toLowerCase()
    return [
      'person',
      {
        last_name: title(person[1]),
        first_name: title(person[2]),
        middle_name: person[3] || null,
        suffix_name: null,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ]
  }
  let hasMail = false
  for (const [j, name] of owners.entries()) {
    const person = party(name)
    if (!person) continue
    const [type, info] = person,
      key = type + '_owner_' + j
    await add(type, key, info, source)
    await link(type + '_has_property', key, 'property')
    // Mailing fields are kept separate even if the street text repeats.
    const place = mail.length === 2 && /^([A-Z][A-Z '-]+) PA (1[89]\d{3}(?:-\d{4})?)$/.exec(mail[1])
    if (place) {
      let mailing
      try {
        mailing = address(mail[0], place[2])
      } catch {
        continue
      }
      mailing.city_name = place[1]
      delete mailing.county_name
      if (!hasMail) await add('normalized_address', 'normalized_address_mail', mailing, source)
      hasMail = true
      await link(type + '_has_mailing_address', key, 'normalized_address_mail')
    }
  }
  // Distinguish the active tax year from dated assessment changes. Tax estimates are not bills.
  const current = grid(
    pages.profileall,
    'Current Assessment',
    'Appraised Value|Assessed Value|Restrict Code',
  )
  check(current.length === 1, 'Multiple current assessments')
  const totals = {}
  for (const [i, key] of ['Appraised', 'Assessed'].entries()) {
    const row = fields(pages.asmtlast, key + ' Value')
    const [land, building, total] = ['Land', 'Building', 'Total'].map((label) =>
      integer(row[key + ' ' + label + ' Value']),
    )
    check(
      land + building === total && total === integer(current[0][i]),
      'Conflicting ' + key + ' amounts',
    )
    totals[key] = { land, building, total }
  }
  const changes = grid(
    pages.assesshist,
    'Assessment History',
    'Appraised Value|Assessed Value|Restrict Code|Effective Date|Reason|Notice Date',
  )
  check(
    integer(changes[0][1]) === totals.Assessed.total,
    'Assessment history conflicts with current roll',
  )
  // Each dated change describes an assessment in its effective year. Do not
  // interpolate intervening years or substitute the notice date for a missing date.
  const dated = []
  for (const [, value, , stamp] of changes) {
    if (!stamp) continue
    const match = /^(\d\d)-([A-Z]{3})-(\d{4})$/.exec(stamp)
    check(match, 'Invalid assessment date')
    const month = 1 + 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(match[2])
    const iso = match[3] + '-' + String(month).padStart(2, '0') + '-' + match[1]
    check(
      +match[3] > 1900 &&
        +match[3] <= +year + 1 &&
        new Date(iso).toISOString().slice(0, 10) === iso &&
        (!dated.length || dated.at(-1).iso > iso),
      'Inconsistent effective date',
    )
    dated.push({ iso, year: +match[3], total: integer(value) })
  }
  check(dated[0]?.total === totals.Assessed.total, 'Cannot date the latest breakdown')
  const effective = dated.find((change) => change.year <= +year)
  check(effective, 'No assessment effective for the tax year')
  // An upcoming appeal can already be displayed in Current Assessment.
  // Attribute the split only to the assessment that it describes.
  const assessments = dated.map((change) => ({ ...change }))
  if (effective.year !== +year) assessments.push({ ...effective, year: +year })
  for (const [i, change] of assessments.entries()) {
    const key = 'tax_' + i
    const tax = {
      tax_year: change.year,
      property_assessed_value_amount: change.total,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    const split = change.iso === dated[0].iso && change.year >= +year
    if (split) {
      tax.property_land_amount = totals.Assessed.land
      tax.property_building_amount = totals.Assessed.building
    }
    await add('tax', key, tax, source, 'assesshist', ...(split ? ['asmtlast'] : []))
    await link('property_has_tax', 'property', key)
    if (change.year === +year) {
      for (const [field, kind, jurisdiction] of [
        ['Municipality', 'Municipal', 'tax_jurisdiction_municipal'],
        ['School District', 'School District', 'tax_jurisdiction_school'],
      ]) {
        if (!p[field]) continue
        await add(
          'tax_jurisdiction',
          jurisdiction,
          { jurisdiction_name: p[field], jurisdiction_type: kind },
          source,
        )
        await link('tax_has_tax_jurisdiction', key, jurisdiction)
      }
    }
  }
  function date(value) {
    const m = /^(\d\d)-(\d\d)-(\d{4})$/.exec(value)
    check(m, 'Invalid history date')
    return calendar(m[3] + '-' + m[1] + '-' + m[2])
  }
  const history = grid(
    pages.salehist,
    'Sales History',
    'Sale Date|Sale Price|Tax Stamps|Deed Book and Page|Grantor|Grantee|Date Recorded',
  )
  const latest = fields(pages.profileall, 'Last Sale')
  check(
    new Set(history.map((row) => JSON.stringify(row))).size === history.length,
    'Duplicate sale records',
  )
  const sales = []
  for (const [i, row] of history.entries()) {
    const [raw, price, stamps, ref, seller, buyer, recorded] = row
    const iso = date(raw)
    if (!i) {
      if (recorded) {
        const d = date(recorded)
        const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ')[
          Number(d.slice(5, 7)) - 1
        ]
        check(
          latest['Date Recorded'] === d.slice(8) + '-' + month + '-' + d.slice(0, 4),
          'Conflicting recording dates',
        )
      } else check(!latest['Date Recorded'], 'Missing recording date')
      check(latest['Tax Stamps'] === stamps, 'Conflicting tax stamps')
      const mon = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ')[
        Number(iso.slice(5, 7)) - 1
      ]
      check(
        latest['Sale Date'] === iso.slice(8) + '-' + mon + '-' + iso.slice(0, 4) &&
          latest['Sale Price'] === price &&
          latest['Deed Book and Page'] === ref &&
          latest.Grantor === seller &&
          latest.Grantee === buyer,
        'Inconsistent latest sale',
      )
    }
    check(!i || iso <= sales.at(-1).facts.ownership_transfer_date, 'Unordered sales')
    check(!price || price.startsWith('$'), 'Unexpected consideration')
    const amount = price ? integer(price.slice(1)) : 0
    const match = /^([A-Z0-9.]+)-([A-Z0-9.]+)$/.exec(ref)
    check(match || !ref || ref === '-', 'Invalid book/page')
    const facts = { ownership_transfer_date: iso }
    // A property-specific Sale Price can predate indexed deed references.
    if (
      amount &&
      singleParcel([legal, ...row].join(' ')) &&
      !(match && history.some((other, j) => i !== j && other[3] === ref))
    )
      facts.purchase_price_amount = amount
    sales.push({ facts, book: match?.[1], page: match?.[2], seller, buyer })
  }
  const salesKey = 'salehist',
    saleSources = [salesKey, source, 'lot']

  for (const [i, sale] of sales.entries()) {
    const key = 'sales_history_' + i
    await add('sales_history', key, sale.facts, ...saleSources)
    await link('property_has_sales_history', 'property', key)
    if (sale.book && sale.page && !/^0+$/.test(sale.book) && !/^0+$/.test(sale.page)) {
      const deed = 'deed_' + i
      await add('deed', deed, { book: sale.book, page: sale.page }, salesKey)
      await link('sales_history_has_deed', key, deed)
      await link('deed_has_file', deed, 'file_' + salesKey)
    }
    for (const [j, v] of [...new Set([sale.seller, sale.buyer])].entries()) {
      const entry = party(v)
      if (!entry) continue
      const [type, info] = entry,
        who = type + '_sale_' + i + '_' + j
      await add(type, who, info, salesKey)
      await link('sales_history_has_' + type, key, who)
    }
  }
  for (const c of caps) await link('property_has_file', 'property', 'file_' + c.name)
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
