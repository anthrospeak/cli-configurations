import { load } from 'cheerio'
const valid = id => typeof id === 'string' && /^[0-9]{7,8}$/.test(id) && !/^0+$/.test(id)
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const placeholder = /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|ADDRESS|UNAVAILABLE|UNDEFINED)\b/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Rdg'.split(' ')
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/

function address(line, locality) {
  const street = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  const city = /^([A-Z][A-Z '-]+?),? OH (4\d{4})(?:[- ](\d{4}))?$/.exec(locality)
  if (!street || !city || placeholder.test(line + ' ' + locality) || /^0+[A-Z]?$/.test(street[3]))
    throw invalidSourceRecord;
  const words = street[2].split(' ')
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unsupported street suffix or ambiguous unit')
  words.pop()
  const pre = direction.test(words[0]) ? words.shift() : null
  if (!words.length || words.some(w => direction.test(w) || !/[A-Z1-9]/.test(w) ||
    /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(w))) throw invalidSourceRecord;
  return {
    street_number: street[1], street_pre_directional_text: pre, street_name: words.join(' '),
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: street[3] || null,
    city_name: city[1], postal_code: city[2], plus_four_postal_code: city[3] || null,
    route_number: null, county_name: 'Stark', state_code: 'OH', country_code: 'US'
  }
}

const url = 'https://realestate.starkcountyohio.gov/datalets/datalet.aspx'
const modes = ["profileall", "valuesall", "values_history", "tax_summary", "sales", "land", "residential", "commercial", "oby"]
const query = (pin, mode) => ({mode: [mode], UseSearch: ['no'], pin: [pin]})

function table($, name) {
  const tables = $('table[id]').toArray().filter(t => $(t).attr('id') === name)
  if (tables.length !== 1) throw Error('Missing or duplicate ' + name)
  return $(tables[0]).find('tr').toArray().map(tr => $(tr).children('th,td').toArray()
    .map(cell => clean($(cell).text()))).filter(row => row.some(Boolean))
}
function fields($, name) {
  const rows = table($, name).filter(row => row[0])
  if (new Set(rows.map(row => row[0])).size !== rows.length || rows.some(row => row.length !== 2))
    throw invalidSourceRecord;
  return Object.fromEntries(rows)
}

function identify($, mode, pin, profile) {
  const header = clean($('h1 td.DataletHeaderBottom[align=right]').text()).toUpperCase()
  const year = $('#hdTaxYear').val()
  if (!valid(pin) || $('#hdPin').val() !== pin || $('#hdXPin').val() !== pin ||
      clean($('h1 td.DataletHeaderTop[align=left]').text()) !== 'Parcel: ' + pin ||
      $('#hdJur').val() !== '000' || $('#hdMode').val() !== mode.toUpperCase() ||
      !/^20\d{2}$/.test(year) || +year > new Date().getUTCFullYear() + 1)
    throw invalidSourceRecord;
  if (mode !== 'profileall') {
    if (header !== profile.header || year !== profile.year)
      throw invalidSourceRecord;
    return profile
  }
  const parcel = fields($, 'Parcel')
  const line = clean(parcel.Address).toUpperCase()
  const unit = clean(parcel.Unit).toUpperCase()
  if (!Object.hasOwn(parcel, 'Unit') || parcel['Tax Roll'] !== 'RP_OH' ||
      (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))) throw invalidSourceRecord;
  const site = address(line + (unit ? ' UNIT ' + unit : ''), clean(parcel['City, State, Zip']).toUpperCase().replace(/(\d{5})-$/, '$1'))
  // The heading places a leading compass point after the suffix on some cards.
  const reordered = site.street_pre_directional_text && !site.street_post_directional_text &&
    line.replace(/^(\S+) (N|S|E|W|NE|NW|SE|SW) (.+)$/, '$1 $3 $2')
  if (header !== line && header !== reordered) throw Error('Profile address conflict')
  const legal = fields($, 'Legal')
  if (legal['Taxing District'] !== parcel['Taxing District'] || legal['District Name'] !== parcel['District Name'])
    throw invalidSourceRecord;
  return {year, header, parcel, site, legal}
}


function nextPages($, job, queue, pin, year) {
  const mode = job.mode
  const links = $('a.NavArrows[title="next page"]').toArray()
  for (const link of links) {
    const href = $(link).attr('href')
    const m = /^\.\.\/Datalets\/Datalet\.aspx\?mode=(\w+)&UseSearch=no&pin=(\d+)&jur=000&taxyr=(\d+)&card=(\d+)&item=(\d+)&State=([\d|]+)&items=(\d+)$/i.exec(href)
    if (!m || m[1] !== mode || m[2] !== pin || m[3] !== year) throw invalidSourceRecord;
    const [, , , , card, item, state, items] = m
    if (job.q.item && job.q.item[0] !== item) continue
    if (+card !== +(job.q.card?.[0] || 1) + 1 || +card > 30) throw Error('Invalid detail sequence')
    const key = mode + '_' + item + '_' + card
    if (queue.some(j => j.key === key)) throw Error('Duplicate detail')
    queue.push({mode, key, q: {...query(pin, mode), jur: ['000'], taxyr: [year],
      card: [card], item: [item], State: [state], items: [items]}})
  }
}
const jobs = pin => modes.map(mode => ({mode, key: mode, q: query(pin, mode)}))

function number(value) {
  const v = clean(value).replace(/[$,]/g, '')
  if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(v) || !Number.isFinite(+v)) throw Error('Invalid amount ' + v)
  return +v
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_to_' + to})
  const source = mode => 'source_http_request_' + mode
  async function emit(type, key, facts, ...sources) {
    await writeJson(key, facts)
    for (const mode of sources) await link(type + '_has_source_http_request', key, source(mode))
  }
  const captures = input.captures.captures
  const pin = captures.find(c => c.name === 'profileall')?.request?.multiValueQueryString?.pin?.[0]
  if (!valid(pin) || captures.length < modes.length) throw invalidSourceRecord;
  const pages = {}
  let profile
  const queue = jobs(pin)
  for (const job of queue) {
    const {mode, key, q: expected} = job
    const name = key.replaceAll('_', '-')
    const req = captures.find(c => c.name === name)?.request
    const q = req?.multiValueQueryString
    if (req?.url !== url || req.method !== 'GET' || Object.keys(q || {}).length !== Object.keys(expected).length ||
        Object.entries(expected).some(([k,v]) => JSON.stringify(q[k]) !== JSON.stringify(v)))
      throw Error('Stark Auditor request mismatch')
    const $ = load(await readCapture(name))
    pages[key] = $
    profile = identify($, mode, pin, profile)
    if (!q.card && $('#hdCard').val() !== '1') throw Error('Unexpected first card')
    nextPages($, job, queue, pin, profile.year)
    await writeJson(source(key), req)
    await link('source_http_request_has_source_document', source(key), input.capture_documents[name])
    await emit('file', 'file_' + key, {
      name: 'Stark County Auditor ' + pin + ' ' + key.replaceAll('_',' '),
      original_url: url + '?' + Object.entries(expected).map(([k,v]) => k + '=' + encodeURIComponent(v[0])).join('&')
    }, key)
  }
  if (captures.length !== queue.length) throw invalidSourceRecord;
  const {parcel, year, legal, site} = profile
  const single = parcel['Land Use Code'] === '510 - R - 1-FAMILY DWELLING'
  if (single && parcel.Class !== 'R - RESIDENTIAL') throw invalidSourceRecord;
  const property = {
    parcel_identifier: pin, property_type: single ? 'SingleFamily' : 'LandParcel',
    property_usage_type: ({'R - RESIDENTIAL':'Residential','C - COMMERCIAL':'Commercial',
      'A - AGRICULTURAL':'Agricultural','I - INDUSTRIAL':'Industrial'})[parcel.Class],
    number_of_units: single ? 1 : undefined, number_of_units_type: single ? 'One' : undefined,
    property_legal_description_text: clean([1,2,3].map(n => legal['Legal Desc ' + n]).join(' ')) || null
  }
  const propertySources = ['profileall']
  const propertyLinks = []
  await emit('parcel', 'parcel', {parcel_identifier: pin}, 'profileall')
  propertyLinks.push(['property_has_parcel', 'property', 'parcel'])
  const [landHead, ...land] = table(pages.land, 'Land Summary')
  const total = land.pop()
  if (landHead.join('|') !== 'Line #|Land Type|Land Code|Square Feet|Acres|Rate|Market Land Value' ||
      !land.length || total[0] !== 'Total:' || land.some(row => row.length !== 7))
    throw invalidSourceRecord;
  const acres = number(parcel.Acres)
  const area = number(total[3])
  if (acres < 0 || Math.abs(number(total[4]) - acres) > 0.011 || area < 0)
    throw invalidSourceRecord;
  const landPages = Object.keys(pages).filter(k => k === 'land' || k.startsWith('land_'))
  if (landPages.length !== land.length) throw Error('Incomplete land details')
  for (const [i,key] of landPages.entries()) {
    const info = fields(pages[key], 'Land')
    const line = land[i]
    if (info['Line #'] !== line[0] || info['Land Code'] !== line[2] ||
        info['Square Feet'] !== line[3] || info.Acres !== line[4])
      throw Error('Conflicting land detail')
  }
  const first = fields(pages.land, 'Land')
  const frontage = land.length === 1 && first['Actual Frontage'] ? number(first['Actual Frontage']) : null
  const depth = land.length === 1 && first['Actual Depth'] ? number(first['Actual Depth']) : null
  await emit('lot', 'lot', {
    lot_size_acre: acres || undefined, lot_area_sqft: area || null,
    lot_type: area > 10890 ? 'GreaterThanOneQuarterAcre' : area ? 'LessThanOrEqualToOneQuarterAcre' : null,
    lot_width_feet: frontage || null, lot_length_feet: depth || null,
    driveway_condition: null, driveway_material: null, fence_height: null, fence_length: null,
    fencing_type: null, landscaping_features: null, lot_condition_issues: null, view: null
  }, 'profileall', ...landPages)
  propertyLinks.push(['property_has_lot', 'property', 'lot'])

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
      structural_damage_indicators: null
    }
  const structure = {...blankStructure}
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
      hvac_unit_issues: null
    }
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
      pool_water_quality: null
    }
  async function layout(name, values, mode, parent) {
    await emit('layout', name, {...blank, ...values}, mode)
    propertyLinks.push(['property_has_layout', 'property', name])
    if (parent) await link('layout_has_layout', parent, name)
  }
  const hasHome = pages.residential('table[id="Residential"]').length
  const hasCommercial = pages.commercial('table[id="Commercial"]').length
  if (hasHome) {
    const card = fields(pages.residential, 'Residential')
    const built = number(card['Year Built'])
    const effective = number(card['Effective Year'])
    const size = number(card['Square Feet'])
    if (card.Card !== '1' || ![built, effective].every(y => Number.isInteger(y) && y >= 1700 && y <= +year) ||
        size <= 0 || Object.keys(pages).some(k => k.startsWith('residential_')))
      throw invalidSourceRecord;
    if (!hasCommercial) {
      property.property_structure_built_year = built
      property.property_effective_built_year = effective
      property.livable_floor_area = String(size)
      property.build_status = card['% Complete'] === '100' ? 'Improved' : undefined
      propertySources.push('residential')
    }
    if (card.Style === '11 - RANCH') structure.architectural_style_type = 'Ranch'
    if (card.Construction === '4 - STUCCO') structure.exterior_wall_material_primary = 'Stucco'
    structure.number_of_stories = number(card.Stories)
    structure.foundation_type = ({'FULL':'Full Basement','PART':'Partial Basement','PARTIAL':'Partial Basement',
      'SLAB':'Slab on Grade','CRAWL':'Crawl Space'})[card.Basement.split(' - ')[1]] || null
    if (card['Finished Basement']) structure.finished_basement_area = number(card['Finished Basement'])
    await emit('structure', 'structure', structure, 'residential')
    propertyLinks.push(['property_has_structure', 'property', 'structure'])
    if (/ - AC\/HEAT$/.test(card['Central Air'])) utility.cooling_system_type = 'CentralAir'
    if (/ - GAS$/.test(card['Heating Fuel Type'])) utility.heating_system_type = 'Gas'
    if (/ - ELECTRIC$/.test(card['Heating Fuel Type'])) utility.heating_fuel_type = 'Electric'
    if (utility.cooling_system_type || utility.heating_system_type || utility.heating_fuel_type) {
      await emit('utility', 'utility', utility, 'residential')
      propertyLinks.push(['property_has_utility', 'property', 'utility'])
    }
    if (card['% Complete'] === '100') {
      await layout('layout', {space_type: 'Building', space_type_index: '1', building_number: 1,
        built_year: built, size_square_feet: size, is_exterior: false, is_finished: true}, 'residential')
      await link('layout_has_structure', 'layout', 'structure')
      let index = 0
      for (const [label, space_type] of [['Bedrooms','Bedroom'],['Full Baths','Full Bathroom'],
        ['Half Baths','Half Bathroom / Powder Room']]) {
        const count = card[label] ? number(card[label]) : 0
        if (!Number.isInteger(count) || count < 0 || count > 60) throw Error('Invalid room count')
        for (let j = 0; j < count; j++) {
          index++
          await layout('layout_room_' + index, {space_type, space_type_index: '1.' + index,
            building_number: 1, is_exterior: false, is_finished: true}, 'residential', 'layout')
        }
      }
    }
  }
  if (hasCommercial) {
    const cards = Object.keys(pages).filter(k => k === 'commercial' || k.startsWith('commercial_0_'))
    const sections = Object.keys(pages).filter(k => k === 'commercial' || k.startsWith('commercial_2_'))
    const [labels, ...rows] = table(pages.commercial, 'Summary of Interior/Exterior Data')
    if (labels[0] !== 'Card' || labels[5] !== 'YearBuilt' || labels[13] !== 'SquareFeet' ||
        rows.length !== sections.length || rows.length !== cards.length) throw invalidSourceRecord;
    for (const [i,key] of cards.entries()) {
      const c = fields(pages[key], 'Commercial')
      const row = rows[i]
      const section = fields(pages[sections[i]], 'Interior/Exterior Details')
      if (section.Card !== c.Card || section['Year Built'] !== c['Year Built'] ||
          section['Square Foot Area'] !== c['Square Feet']) throw invalidSourceRecord;
      if (c.Card !== row[0] || c['Year Built'] !== row[5] || c['Square Feet'] !== row[13])
        throw invalidSourceRecord;
      if (c['Percent Complete'] === '100%') {
        await layout('layout_commercial_' + i, {space_type: 'Building', space_type_index: c['Building Number'],
          building_number: number(c['Building Number']), built_year: number(c['Year Built']),
          size_square_feet: number(c['Square Feet']), is_exterior: false, is_finished: true}, key)
        const skey = 'structure_commercial_' + i
        await emit('structure', skey, {...blankStructure,
          number_of_stories: number(section['# of Stories']),
          exterior_wall_material_primary: section.Construction === '2 - BRICK' ? 'Brick' : null
        }, sections[i])
        if (!hasHome && cards.length === 1) propertyLinks.push(['property_has_structure', 'property', skey])
        await link('layout_has_structure', 'layout_commercial_' + i, skey)
        property.build_status = 'Improved'
        propertySources.push(key)
      }
    }
  }

  for (const name of Object.keys(pages).filter(k => k === 'oby' || k.startsWith('oby_'))) {
    if (!pages[name]('table[id="Other Building and Yard Improvement"]').length) continue
    const item = fields(pages[name], 'Other Building and Yard Improvement')
    if (item.Description !== 'POOL' || item['% Complete'] !== '100') continue
    const index = item.Card + '.' + item['Line #']
    await layout('layout_pool_' + name, {space_type: 'Pool Area', space_type_index: index,
      built_year: number(item['Year Built']), size_square_feet: number(item.Area),
      pool_type: item['Construction Type'] === 'C11 - FIBERGLASS (POOLS)' ? 'Fiberglass' : null,
      is_exterior: true, is_finished: true}, name)
  }
  await emit('property', 'property', property, ...propertySources)
  await emit('normalized_address', 'normalized_address', site, 'profileall')
  await link('property_has_address', 'property', 'normalized_address')
  for (const mode of Object.keys(pages)) await link('property_has_file', 'property', 'file_' + mode)
  await emit('location', 'location', {township: null, range: null, section: null, block: null}, 'profileall')
  await link('property_has_location', 'property', 'location')
  for (const relation of propertyLinks) await link(...relation)
  const appraisal = fields(pages.valuesall, 'Appraised Value (100%)')
  const assessment = fields(pages.valuesall, 'Assessed Value (35%)')
  if (appraisal.Year !== year || number(assessment['Assessed Land']) + number(assessment['Assessed Building']) !==
      number(assessment['Assessed Total'])) throw invalidSourceRecord;
  const [head, ...history] = table(pages.values_history, 'Value History')
  if (head.join('|') !== 'Year|Land|Building|Total|CAUV' || history[0]?.[0] !== year)
    throw invalidSourceRecord;
  const [labels, ...bills] = table(pages.tax_summary, 'Tax Summary')
  if (labels.join('|') !== 'Rolltype|Effective Year|Project|Cycle|Original Charge|Adjustments|Payments|Total')
    throw invalidSourceRecord;
  const cycles = new Map()
  for (const row of bills) {
    if (row[0] !== 'RP_OH' || row[2]) continue
    const [, y, , cycle, charge, adjustment] = row
    if (!/^\d{4}$/.test(y) || !/^[12]$/.test(cycle) || row.length !== 8)
      throw invalidSourceRecord;
    if (!cycles.has(y)) cycles.set(y, new Map())
    const half = cycles.get(y)
    if (half.has(cycle)) throw Error('Conflicting tax cycle')
    half.set(cycle, Math.round(100 * (number(charge) + number(adjustment))))
  }
  const years = new Set()
  for (const row of history) {
    const [y, land, building, total, cauv] = row
    if (row.length !== 5 || !/^\d{4}$/.test(y) || y > year || +y < 1800 || years.has(y) ||
        number(land) + number(building) !== number(total) || number(land) < 0 || number(building) < 0)
      throw invalidSourceRecord;
    years.add(y)
    const current = y === year
    const refs = ['values_history']
    if (current) {
      if (['Appraised Land','Appraised Building','Appraised Total'].some((k,j) =>
        number(appraisal[k]) !== number(row[j+1]))) throw invalidSourceRecord;
      refs.push('valuesall', 'profileall')
    }
    const halves = cycles.get(y)
    const annual = halves?.size === 2 ? (halves.get('1') + halves.get('2')) / 100 : undefined
    if (annual != null) refs.push('tax_summary')
    const key = 'tax_' + y
    await emit('tax', key, {
      tax_year: +y, property_land_amount: number(land), property_building_amount: number(building),
      property_market_value_amount: number(total), agricultural_valuation_amount: cauv ? number(cauv) : undefined,
      property_assessed_value_amount: current ? number(assessment['Assessed Total']) : undefined,
      millage_rate: current && parcel['Effective Tax Rate'] ? number(parcel['Effective Tax Rate']) : undefined,
      yearly_tax_amount: annual, monthly_tax_amount: null, period_start_date: null, period_end_date: null
    }, ...refs)
    await link('property_has_tax', 'property', key)
  }
  if (parcel['District Name']) {
    await emit('tax_jurisdiction', 'tax_jurisdiction', {
      jurisdiction_name: parcel['District Name'], jurisdiction_type: null
    }, 'profileall')
    await link('tax_has_tax_jurisdiction', 'tax_' + year, 'tax_jurisdiction')
  }
  const [columns, ...sales] = table(pages.sales, 'Sales Summary')
  const details = Object.keys(pages).filter(k => k === 'sales' || k.startsWith('sales_'))
  if (!sales.length || details.length !== sales.length ||
      columns.join('|') !== 'Date|Price|Conveyance #|Arms|Validity|Instrument|# of Parcels')
    throw invalidSourceRecord;
  let previous
  for (const [i,row] of sales.entries()) {
    const page = details[i]
    const detail = fields(pages[page], 'Sales History')
    if (JSON.stringify(table(pages[page], 'Sales Summary')) !== JSON.stringify([columns, ...sales]) ||
        ['Sale Date','Sale Price','Conveyance #','Armslength','Sale Validity Code','Instrument Type','# of Parcels']
          .some((k,j) => j !== 4 && detail[k] !== row[j])) throw invalidSourceRecord;
    const [d,m,y] = row[0].split('-')
    const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(m) + 1
    const day = y + '-' + String(month).padStart(2,'0') + '-' + d
    if (row.length !== 7 || !/^\d\d-[A-Z]{3}-\d{4}$/.test(row[0]) || !month || +y < 1800 ||
        new Date(Date.UTC(+y, month-1, +d)).toISOString().slice(0,10) !== day ||
        ['1899-12-30','1900-01-01','1970-01-01'].includes(day) || Date.parse(day) > Date.now() ||
        (previous && previous < day)) throw invalidSourceRecord;
    previous = day
    const amount = row[1] ? number(row[1]) : null
    if (amount < 0) throw invalidSourceRecord;
    const key = 'sales_history_' + (i + 1)
    await emit('sales_history', key, {
      ownership_transfer_date: day, purchase_price_amount: row[6] === '1' && amount > 0 ? amount : undefined
    }, ...new Set(['sales', page]))
    if (i === 0) await link('property_has_sales_history', 'property', key)
    if (i !== 0) await link('property_has_sales_history', 'property', key)
    const deed_type = ({'QC-Quit Claim Deed':'Quitclaim Deed', "SD-Sheriff's Deed":"Sheriff's Deed",
      'LW-Limited (Specialty) Warranty Deed':'Special Warranty Deed','WD-Warranty Deed':'Warranty Deed'})[row[5]]
    const instrument_number = clean(detail['Instrument #']) || undefined
    if (deed_type || (instrument_number && /Deed$/.test(row[5]))) {
      const deed = 'deed_' + (i + 1)
      await emit('deed', deed, {deed_type, instrument_number}, page)
      await link('sales_history_has_deed', key, deed)
    }
    const buyer = detail.Buyer
    if (/^[A-Z0-9 .'-]+ (?:CORP|LLC|INC|LTD)\.?$/.test(buyer)) {
      const company = 'company_buyer_' + (i + 1)
      await emit('company', company, {name: buyer, sunbiz_document_number: null}, page)
      await link('sales_history_has_company', key, company)
    } else {
      const match = /^([A-Z]{2,}) ([A-Z]{2,}) ([A-Z])$/.exec(buyer)
      if (match && !/\b(?:TRUST|COMPANY|ESTATE|HEIRS|BANK|CITY|STATE|COUNTY|TR|LLC|INC|CORP)\b/.test(buyer)) {
        const person = 'person_buyer_' + (i + 1)
        const title = s => s[0] + s.slice(1).toLowerCase()
        await emit('person', person, {last_name: title(match[1]), first_name: title(match[2]),
          middle_name: match[3], birth_date: null, prefix_name: null, suffix_name: null,
          us_citizenship_status: null, veteran_status: null}, page)
        await link('sales_history_has_person', key, person)
      }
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
