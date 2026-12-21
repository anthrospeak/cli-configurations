import { load } from 'cheerio'
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const pinPattern = /^[A-Z]\d{2} \d{5} \d{4}$/
const invalid =
  /\b(?:UNKNOWN|UNK|UNNAMED|NO NAME|NONAME|NONE|NULL|ADDRESS|SITUS|UNAVAILABLE|NOT ASSIGNED|UNASSIGNED|VACANT|UNDETERMINED|VARIOUS|MULTIPLE|TBD|EXEMPT|WITHHELD|REDACTED|NO SITE|N\/?A|TEST|P O BOX|PO BOX|PENDING)\b/
const directions = /^(?:N|E|S|W|NE|NW|SE|SW)$/
const suffixes =
  'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(
    ' ',
  )
function address(value) {
  const line = clean(value).toUpperCase()
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(
    line,
  )
  if (!m || invalid.test(line) || /^0+$|^-|-$/.test(m[3] || '') || /^9{5,}$/.test(m[1]))
    throw Error('Missing or placeholder property address')
  const words = m[2].split(' ')
  const post = directions.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.find((s) => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unknown street suffix or unit')
  words.pop()
  const pre = directions.test(words[0]) ? words.shift() : null
  if (
    !words.length ||
    words.some(
      (s) =>
        directions.test(s) || !/[A-Z]/.test(s) || /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Montgomery',
    state_code: 'OH',
    country_code: 'US',
  }
}
function rows($, table) {
  if (table.length !== 1) throw Error('Missing or duplicate record table')
  return table
    .children('tbody,thead,tfoot')
    .children('tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .children('td,th')
        .toArray()
        .map((td) => clean($(td).text())),
    )
    .filter((r) => r.some(Boolean))
}
function fields(data) {
  const pairs = data.filter((r) => r[0])
  if (pairs.some((r) => r.length !== 2) || new Set(pairs.map((r) => r[0])).size !== pairs.length)
    throw Error('Inconsistent record fields')
  return Object.fromEntries(pairs)
}
const base = 'https://go.mcohio.org/applications/treasurer/search/'
function table($, name) {
  const caption = $('caption').filter((i, e) => clean($(e).text()).startsWith(name))
  return rows($, caption.parent('table'))
}
function identify($, name, pin, year, summary) {
  if (!pinPattern.test(pin) || !/^20\d{2}$/.test(year)) throw invalidSourceRecord;
  if (name === 'saleshist') {
    // The separate history does not repeat the parcel number. Require both
    // the keyed link on this parcel and agreement with its most recent sale.
    const [header, latest, ...rest] = table($, 'Property sales history')
    if (
      header?.join('|') !== 'Sales date|Sales price' ||
      !latest ||
      latest[0] !== summary.date ||
      latest[1] !== summary.price ||
      [latest, ...rest].some((r) => r.length !== 2 || !r[0])
    )
      throw invalidSourceRecord;
    return summary
  }
  const selection = $('section[aria-labelledby=selected-parcel-heading]')
  if (
    clean(selection.find('td[width="30%"]').first().text()) !== 'Current Parcel ID: ' + pin ||
    selection.find('input[name=parid]').val() !== pin ||
    $('#selected-taxyear option[selected]').val() !== year
  )
    throw invalidSourceRecord;
  if (name !== 'master') return summary
  const parcel = fields(table($, 'Parcel details'))
  const site = address(parcel.Address)
  if (clean($('h2.section-heading').text()) !== 'Parcel summary for tax year ' + year)
    throw invalidSourceRecord;
  if (!modes.includes('saleshist')) return { site }
  const link = $('caption a[href^="saleshist.cfm"]')
  if (
    link.length !== 1 ||
    link.attr('href') !== 'saleshist.cfm?parid=' + encodeURIComponent(pin) + '&taxyr=' + year + '&own1='
  )
    throw invalidSourceRecord;
  const sale = fields(table($, 'Most recent sale').slice(1))
  if (!sale.Date || !sale.Price) throw invalidSourceRecord;
  return { site, date: sale.Date, price: sale.Price }
}
const modes = ['master', 'cama', 'saleshist']
function num(s) {
  if (s == null || s === '') return undefined
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)?(?:\.\d+)?$/.test(s) || !/\d/.test(s))
    throw Error('Invalid number')
  return Number(s.replace(/[$,]/g, ''))
}

function dateOf(y, m, d) {
  const iso = [y, m, d].join('-')
  if (
    !/^\d{4}-\d\d-\d\d$/.test(iso) ||
    new Date(iso).toISOString().slice(0, 10) !== iso ||
    iso < '1800-01-01' ||
    iso === '1899-12-30' ||
    iso > new Date().toISOString().slice(0, 10)
  )
    throw invalidSourceRecord;
  return iso
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  async function document(name, request, title) {
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    const query = Object.entries(request.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'))
      .join('&')
    await emit('file', 'file_' + name, { name: title, original_url: request.url + '?' + query }, name)
  }
  async function emit(type, key, facts, ...names) {
    await writeJson(key, facts)
    for (const name of names)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + name)
  }
  function link(type, from, to) {
    return writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  }
  if (captures.length !== modes.length) throw invalidSourceRecord;
  let summary, pin, year
  const pages = {}
  for (const name of modes) {
    const request = captures.find((c) => c.name === name)?.request
    const q = request?.multiValueQueryString
    pin ??= q?.parid?.[0]
    year ??= q?.taxyr?.[0]
    if (
      request?.method !== 'GET' ||
      request.url !== base + name + '.cfm' ||
      q?.parid?.join() !== pin ||
      q.taxyr?.join() !== year ||
      q.own1?.length !== 1 ||
      q.own1[0] !== '' ||
      Object.keys(q).length !== 3
    )
      throw invalidSourceRecord;
    const $ = load(await readCapture(name))
    summary = identify($, name, pin, year, summary)
    pages[name] = $
    await document(name, request, 'Montgomery County Treasurer ' + pin + ' ' + year + ' ' + name)
  }
  const p = pages.master,
    site = summary.site
  const addressSources = ['master'],
    propertySources = pages.cama ? ['master', 'cama'] : ['master']
  const parcel = fields(table(p, 'Parcel details'))
  const legal = clean(
    table(p, 'Legal description')
      .map((r) => r[1])
      .join(' '),
  )
  const single = parcel.Class === 'R' && ['510', '511'].includes(parcel['Land use code'])
  const usage = { R: 'Residential', C: 'Commercial', I: 'Industrial', A: 'Agricultural' }[parcel.Class]
  const b = pages.cama ? fields(table(pages.cama, 'Dwelling information')) : {}
  const built = num(b['Year Built']),
    area = num(b['Square Feet']),
    totalArea = undefined
  if (built && (!Number.isInteger(built) || built < 1700 || built > new Date().getUTCFullYear() + 1))
    throw invalidSourceRecord;
  await emit(
    'property',
    'property',
    {
      parcel_identifier: pin,
      property_type: single ? 'SingleFamily' : 'LandParcel',
      property_legal_description_text: legal || null,
      property_usage_type: usage,
      property_structure_built_year: built || undefined,
      build_status: built ? 'Improved' : undefined,
      livable_floor_area: area ? String(area) : undefined,
      total_area: totalArea ? String(totalArea) : undefined,
    },
    ...propertySources,
  )
  await emit('normalized_address', 'normalized_address', site, ...addressSources)
  await link('property_has_address', 'property', 'normalized_address')
  await emit(
    'location',
    'location',
    { township: null, range: null, section: null, block: null },
    ...addressSources,
  )
  await link('property_has_location', 'property', 'location')
  for (const { name } of captures) await link('property_has_file', 'property', 'file_' + name)
  const ownerSources = ['master'],
    landSources = ['master'],
    buildingSources = ['cama']
  const owner = clean(
    table(p, 'Current owner')
      .map((r) => r[1])
      .join(' '),
  )
  const acres = num(parcel['Total acres']),
    depth = null,
    width = null,
    sqft = null
  const stories = num(/^(\d+(?:\.\d+)?) STORY/.exec(b['Story Height'])?.[1])
  const style = b.Style,
    walls = b.Construction,
    basement = b.Basement,
    finished = undefined
  const heat = b.Heating,
    fuel = b['Heat Fuel']
  const rooms = [b.Bedrooms, b['Full Baths'], b['Half Baths']].map(num)
  rooms.push(num(b['Family Rooms']))
  if (!built || !area || !rooms.every(Number.isInteger)) throw invalidSourceRecord;
  await emit('parcel', 'parcel', { parcel_identifier: pin }, ...addressSources)
  await link('property_has_parcel', 'property', 'parcel')
  if (acres || sqft || depth || width) {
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
    if (acres) {
      lot.lot_size_acre = acres
      lot.lot_type = acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    }
    lot.lot_area_sqft = sqft || null
    lot.lot_length_feet = depth || null
    lot.lot_width_feet = width || null
    await emit('lot', 'lot', lot, ...landSources)
    await link('property_has_lot', 'property', 'lot')
  }
  const empty = {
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
  async function layout(key, facts, parent) {
    await emit('layout', key, { ...empty, ...facts }, ...buildingSources)
    await link('property_has_layout', 'property', key)
    if (parent) await link('layout_has_layout', 'layout', key)
  }
  if (built || area) {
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
    structure.number_of_stories = stories || undefined
    structure.architectural_style_type =
      { RANCH: 'Ranch', COLONIAL: 'Colonial', TUDOR: 'Tudor' }[style] || null
    structure.exterior_wall_material_primary =
      { BRICK: 'Brick', STUCCO: 'Stucco', VINYL: 'Vinyl Siding' }[walls] || null
    structure.foundation_type =
      {
        FULL: 'Full Basement',
        PART: 'Partial Basement',
        PARTIAL: 'Partial Basement',
        CRAWL: 'Crawl Space',
      }[basement] || null
    if (structure.foundation_type?.includes('Basement')) structure.finished_basement_area = finished
    await emit('structure', 'structure', structure, ...buildingSources)
    await link('property_has_structure', 'property', 'structure')
    await layout('layout', {
      space_type: 'Building',
      space_type_index: '1',
      building_number: 1,
      built_year: built || undefined,
      livable_area_sq_ft: area || undefined,
      total_area_sq_ft: totalArea || undefined,
      is_finished: true,
      is_exterior: false,
    })
    await link('layout_has_structure', 'layout', 'structure')
    let n = 0
    for (const [i, type] of [
      'Bedroom',
      'Full Bathroom',
      'Half Bathroom / Powder Room',
      'Family Room',
    ].entries()) {
      const count = rooms[i]
      if (count == null) continue
      if (!Number.isInteger(count) || count > 100) throw Error('Invalid room count')
      for (let j = 0; j < count; j++)
        await layout(
          'layout_room_' + ++n,
          {
            space_type: type,
            space_type_index: '1.' + n,
            building_number: 1,
            is_finished: true,
            is_exterior: false,
          },
          true,
        )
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
    utility.heating_system_type = /^CENTRAL/.test(heat) ? 'Central' : null
    utility.cooling_system_type = /CENTRAL.*A\/C/.test(heat) ? 'CentralAir' : null
    utility.heating_fuel_type = {
      ELECTRIC: 'Electric',
      OIL: 'Oil',
      PROPANE: 'Propane',
      'NATURAL GAS': 'NaturalGas',
    }[fuel]
    if (Object.values(utility).some(Boolean)) {
      await emit('utility', 'utility', utility, ...buildingSources)
      await link('property_has_utility', 'property', 'utility')
      await link('layout_has_utility', 'layout', 'utility')
    }
  }
  await party(owner, 'property', ownerSources)
  async function party(owner, target, sources) {
    const company = /\b(?:LLC|INC|CORP|LTD|COMPANY)\.?$/.test(owner) && !/\bAND\b| & /.test(owner)
    const person = /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]))?(?: (SR|JR))?$/.exec(owner)
    if (company) {
      await emit(
        'company',
        'company_' + target,
        { name: owner, sunbiz_document_number: null },
        ...sources,
      )
      await link('company_has_property', 'company_property', 'property')
    } else if (
      person &&
      !/\b(?:TR|TRUST|TRUSTEE|BANK|CO|ASSOCIATION|ESTATE|HEIRS|AND|OR|ET AL|CITY|STATE|DEPARTMENT|UNITED STATES|SECRETARY|SURV|HOME|HOMES|REALTY|INVESTMENTS|MORTGAGE|PROPERTIES|HOUSING|FUND|FINANCE|GROUP)\b/.test(
        owner,
      )
    ) {
      const title = (s) => s[0] + s.slice(1).toLowerCase()
      await emit(
        'person',
        'person_' + target,
        {
          last_name: title(person[1]),
          first_name: title(person[2]),
          middle_name: person[3] || null,
          prefix_name: null,
          suffix_name: person[4] ? title(person[4]) + '.' : null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        ...sources,
      )
      await link('person_has_property', 'person_property', 'property')
    }
  }
  const [columns, ...current] = table(p, 'Current values')
  if (
    columns.join('|') !== 'Type|35%|100%' ||
    current.map((r) => r[0]).join('|') !== 'Land|Improvements|CAUV|Total' ||
    current.some((r) => r.length !== 3 || !r[1] || !r[2])
  )
    throw Error('Invalid Treasurer values')
  const [land, building, ag, market] = current.map((r) => num(r[2]))
  const [al, ab, , assessed] = current.map((r) => num(r[1]))
  if (land + building !== market || al + ab !== assessed) throw Error('Conflicting roll totals')
  const district = fields(table(p, 'Tax district'))
  await emit(
    'tax',
    'tax',
    {
      tax_year: Number(year),
      property_market_value_amount: market,
      property_assessed_value_amount: assessed,
      property_land_amount: land,
      property_building_amount: building,
      agricultural_valuation_amount: ag,
      millage_rate: num(district['Total rate']),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    },
    'master',
  )
  await link('property_has_tax', 'property', 'tax')
  const history = table(pages.saleshist, 'Property sales history').slice(1)
  let last
  const seen = new Set()
  for (const [i, [date, price]] of history.entries()) {
    const [m, d, y] = date.split('-')
    const day = dateOf(y, m, d)
    if ((last && day > last) || seen.has(date + '|' + price))
      throw invalidSourceRecord;
    last = day
    seen.add(date + '|' + price)
    const key = 'sales_history_' + (i + 1)
    // Consideration may include multiple parcels. No allocation is printed.
    await emit(
      'sales_history',
      key,
      { ownership_transfer_date: day },
      'saleshist',
      ...(i ? [] : ['master']),
    )
    await link('property_has_sales_history', 'property', key)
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
