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
const url = 'https://www.mcrealestate.org/datalets/datalet.aspx'
function query(mode, pin, year) {
  return { mode: [mode], UseSearch: ['no'], pin: [pin], jur: ['000'], taxyr: [year] }
}
// Follow only the same parcel's numbered card links. State here is the
// public iasWorld card position (digits and separators), not a session.
function nextCard($, mode, pin, year, card) {
  const next = $('a.NavArrows[title="next page"]')
  if (!next.length) return null
  const href = next.attr('href')
  const prefix =
    '../Datalets/Datalet.aspx?mode=' +
    mode +
    '&UseSearch=no&pin=' +
    encodeURIComponent(pin) +
    '&jur=000&taxyr=' +
    year +
    '&card=' +
    (card + 1)
  const rest =
    href?.startsWith(prefix) &&
    /^&item=(\d+)&State=([0-9|]+)&items=(\d+)$/.exec(href.slice(prefix.length))
  if (next.length !== 1 || !['sales', 'land'].includes(mode) || !rest)
    throw invalidSourceRecord;
  return {
    ...query(mode, pin, year),
    card: [String(card + 1)],
    item: [rest[1]],
    State: [rest[2]],
    items: [rest[3]],
  }
}
function identify($, mode, pin, year, street, card) {
  const line = clean($('td.DataletHeaderBottom[align=left]').text())
  if (
    !pinPattern.test(pin) ||
    !/^20\d{2}$/.test(year) ||
    clean($('td.DataletHeaderTop[align=left]').text()) !== 'PARID: ' + pin ||
    $('#hdPin').val() !== pin ||
    $('#hdXPin').val() !== pin ||
    $('#hdCard').val() !== String(card) ||
    $('#hdMode').val() !== mode.toUpperCase() ||
    $('#hdJur').val() !== '000' ||
    $('#hdTaxYear').val() !== year ||
    $('#hdXTaxYr').val() !== year ||
    !line.startsWith('PARCEL LOCATION: ') ||
    (street && street !== line) ||
    !card
  )
    throw invalidSourceRecord;
  address(line.slice(17))
  return line
}
const modes = ['profileall', 'land', 'value_hist', 'sales']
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
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures.map((c) => ({ ...c, name: c.name.replaceAll('-', '_') }))
  async function document(name, request, title) {
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name.replaceAll('_', '-')],
    )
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
  const tasks = modes.map((name) => ({ name, card: 1 }))
  const pages = {}
  let pin, year, street
  for (const { name, card, next } of tasks) {
    const label = name.replace(/_\d+$/, '')
    const req = captures.find((c) => c.name === name)?.request
    const q = req?.multiValueQueryString
    pin ??= q?.pin?.[0]
    year ??= q?.taxyr?.[0]
    const mode = label,
      roll = year
    const params = next || query(mode, pin, roll)
    if (
      req?.method !== 'GET' ||
      req.url !== url ||
      Object.keys(q).length !== Object.keys(params).length ||
      Object.keys(params).some((k) => q[k]?.join() !== params[k][0])
    )
      throw Error('Auditor query conflict')
    const $ = load(await readCapture(name.replaceAll('_', '-')))
    street = identify($, mode, pin, roll, street, card)
    const following = nextCard($, mode, pin, roll, card)
    if (following) tasks.push({ name: mode + '_' + (card + 1), card: card + 1, next: following })
    pages[name] = $
    await document(
      name,
      req,
      'Montgomery County Auditor ' + pin + ' ' + roll + ' ' + mode.replaceAll('_', ' '),
    )
  }
  if (captures.length !== tasks.length) throw invalidSourceRecord;
  const profile = pages.profileall
  const site = address(street.slice(17))
  const propertySources = ['profileall'],
    addressSources = captures.map((c) => c.name)
  const lines = rows(profile, profile('#Legal'))
  const info = fields(lines)
  if (lines[0]?.[0] !== 'Legal Description' || !info['Land Use Description'])
    throw Error('Missing legal description section')
  const legal = clean(
    lines
      .slice(
        0,
        lines.findIndex((r) => r[0] === 'Land Use Description'),
      )
      .map((r) => r[1])
      .join(' '),
  )
  const use = info['Land Use Description']
  const usage = { R: 'Residential', C: 'Commercial', I: 'Industrial', A: 'Agricultural' }[use[0]]
  const single = /^R - SINGLE FAMILY(?: DWELLING)?(?:,|$)/.test(use)
  const b = fields(rows(profile, profile('#Building')))
  const built = num(b['Year Built']),
    area = num(b['Square Feet of Living Area'])
  const totalArea = num(b['Total Square Footage'])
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
  const owners = rows(profile, profile('#Owner'))
  const owner = owners.length === 2 && owners[0][0] === 'Name' ? owners[1][0] : ''
  const ownerSources = propertySources,
    buildingSources = propertySources
  const landSources = Object.keys(pages).filter((n) => n === 'land' || n.startsWith('land_'))
  const land = landSources.map((n, i) => {
    const line = fields(rows(pages[n], pages[n]('#Land')))
    if (line['Line Number'] !== String(i + 1)) throw Error('Conflicting land line')
    return line
  })
  function total(label) {
    const sizes = land.map((row) => num(row[label]))
    if (sizes.every((v) => v > 0)) return Number(sizes.reduce((a, b) => a + b, 0).toFixed(6))
  }
  const sum = total('Acres'),
    acres = num(info.Acres) || sum,
    sqft = total('Square Feet')
  const depth = land.length === 1 ? num(land[0].Depth) : null
  const width = land.length === 1 ? num(land[0]['Actual Frontage']) : null
  if (
    (sum && Math.abs(sum - acres) > 0.0001 * land.length) ||
    (sqft && acres && Math.abs(sqft - acres * 43560) > 10 * land.length)
  )
    throw Error('Conflicting land measurements')
  landSources.push('profileall')
  const stories = num(b['Number of Stories']),
    style = b['Building Style'],
    walls = b['Exterior Wall Material']
  const basement = b.Basement,
    finished = num(b['Finished Basemt Living Area (Sq. Ft.)'])
  const heat = b['Central Heat/Air Cond'],
    fuel = b['Heating Fuel Type']
  const counts = b['Total Rms/Bedrms/Baths/Half Baths']?.split('/').map(num)
  if (counts?.length !== 4 || counts[1] > counts[0]) throw Error('Invalid room summary')
  const rooms = counts.slice(1)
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
    for (const [i, type] of ['Bedroom', 'Full Bathroom', 'Half Bathroom / Powder Room'].entries()) {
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
      if (target === 'property') await link('company_has_property', 'company_property', 'property')
      else await link('sales_history_has_company', target, 'company_' + target)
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
      if (target === 'property') await link('person_has_property', 'person_property', 'property')
      else await link('sales_history_has_person', target, 'person_' + target)
    }
  }
  {
    const history = pages['value_hist']
    const [head, ...values] = rows(history, history('table[id=""]'))
    if (head?.join('|') !== 'Tax Year|Total Value|Assessment Reason' || !values.length)
      throw invalidSourceRecord;
    const tentative = profile('table[id*="Tentative Values"]')
    const amounts = new Map()
    function valuation($, table, year, ref, assessed) {
      const [header, ...lines] = rows($, table)
      if (
        header.join('|') !== (assessed ? '|35% 100%' : '|100%') ||
        lines.map((r) => r[0]).join('|') !== 'Land|Improvements|CAUV|Total'
      )
        throw Error('Unexpected valuation columns ' + JSON.stringify(header))
      const cols = lines.map((r) => r[1].split(' ').map(num))
      const [land, building, ag, total] = cols.map((r) => r.at(-1))
      if (
        cols.some((c) => c.length !== (assessed ? 2 : 1)) ||
        land + building !== total ||
        (assessed && cols[0][0] + cols[1][0] !== cols[3][0])
      )
        throw Error('Valuation totals conflict')
      amounts.set(year, { land, building, ag, total, assessed: assessed ? cols[3][0] : undefined, ref })
    }
    if (tentative.length) {
      if (!tentative.attr('id').includes(year + ' Tentative Values'))
        throw invalidSourceRecord;
      valuation(profile, tentative, year, 'profileall', false)
    }
    let last
    for (const row of values) {
      const [y, amount] = row
      if (row.length !== 3 || !/^(?:19|20)\d{2}$/.test(y) || y > year || (last && y <= last) || !amount)
        throw invalidSourceRecord;
      last = y
      const v = amounts.get(y)
      if (v && v.total !== num(amount)) throw invalidSourceRecord;
      const refs = ['value_hist']
      if (v) refs.push(v.ref)
      const key = 'tax_' + y
      await emit(
        'tax',
        key,
        {
          tax_year: Number(y),
          property_market_value_amount: num(amount),
          property_assessed_value_amount: v?.assessed,
          property_land_amount: v?.land ?? null,
          property_building_amount: v?.building ?? null,
          agricultural_valuation_amount: v?.ag,
          monthly_tax_amount: null,
          period_start_date: null,
          period_end_date: null,
        },
        ...refs,
      )
      await link('property_has_tax', 'property', key)
      amounts.delete(y)
    }
    if (last !== year || amounts.size) throw invalidSourceRecord;
  }
  const [columns, ...summary] = rows(profile, profile('#Sales'))
  const source = pages.sales
  const [hdr, ...history] = rows(source, source('#Sales'))
  if (
    hdr?.join('|') !== 'Date|Sale Price|Deed Reference|Seller|Buyer' ||
    columns.join() !== hdr.join() ||
    !history.length ||
    summary.length > history.length ||
    JSON.stringify(summary) !== JSON.stringify(history.slice(-summary.length))
  )
    throw invalidSourceRecord;
  if (Object.keys(pages).filter((k) => /^sales(?:_|$)/.test(k)).length !== history.length)
    throw invalidSourceRecord;
  let next
  const seen = new Set()
  for (const [i, row] of history.reverse().entries()) {
    const [date, price, ref] = row
    const [day, mon, yy] = date.split('-')
    const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(mon) + 1
    if (row.length !== 5 || !/^\d\d-[A-Z]{3}-\d\d$/.test(date) || !month || seen.has(date + '|' + ref))
      throw invalidSourceRecord;
    seen.add(date + '|' + ref)
    const y = +yy > +year.slice(-2) ? '19' + yy : '20' + yy
    if (/^(19|20)\d{10}$/.test(ref) && Math.abs(+ref.slice(0, 4) - Number(y)) > 1)
      throw Error('Ambiguous transfer century')
    const daySold = dateOf(y, String(month).padStart(2, '0'), day)
    if (next && daySold > next) throw Error('Conflicting transfer order')
    next = daySold
    const key = 'sales_history_' + (i + 1)
    const refs = ['sales']
    if (i < summary.length) refs.push('profileall')
    // Neither sale grid establishes the parcel count or allocates the total.
    const card = history.length - i
    const pageName = card === 1 ? 'sales' : 'sales_' + card
    const $ = pages[pageName]
    if (!$ || JSON.stringify(rows($, $('#Sales')).slice(1).reverse()) !== JSON.stringify(history))
      throw invalidSourceRecord;
    const details = fields(rows($, $('table[id="Sale Details"]')))
    if (details.Date !== date || details['Deed Reference'] !== ref || details['Sale Price'] !== price)
      throw invalidSourceRecord;
    if (card !== 1) refs.push(pageName)
    const kind = {
      'GENERAL WARRANTY DEED': 'Warranty Deed',
      'WARRANTY DEED': 'Warranty Deed',
      'LIMITED WARRANTY DEED': 'Special Warranty Deed',
      'SPECIAL WARRANTY DEED': 'Special Warranty Deed',
      'SPECIAL WARRANTY': 'Special Warranty Deed',
      'QUIT CLAIM DEED': 'Quitclaim Deed',
      'QUITCLAIM DEED': 'Quitclaim Deed',
      'SHERIFF DEED': "Sheriff's Deed",
      "SHERIFF'S DEED": "Sheriff's Deed",
    }[details['Instrument Type']]
    await emit('sales_history', key, { ownership_transfer_date: daySold }, ...refs)
    await link('property_has_sales_history', 'property', key)
    if (ref || kind) {
      const deed = 'deed_' + (i + 1)
      await emit('deed', deed, { instrument_number: ref || undefined, deed_type: kind }, pageName)
      await link('sales_history_has_deed', key, deed)
      await link('deed_has_file', deed, 'file_' + pageName)
    }
    await party(row[4], key, refs)
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
