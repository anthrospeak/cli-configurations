import { load } from 'cheerio'
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const pinPattern = /^[A-Z]\d{13}$/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')

function address(line, unit = '') {
  const street = clean(line).toUpperCase()
  const invalid = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX)\b/
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(street)
  const extra = clean(unit).toUpperCase().replace(/^(?:APT |UNIT |SUITE |STE |# ?)/, '')
  if (!m || invalid.test(street) || invalid.test(extra) ||
      (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(extra)) ||
      (extra && m[3] && m[3] !== extra) || /^0+$/.test(extra || m[3] || ''))
    throw invalidSourceRecord;
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unknown street suffix or unmarked unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z]/.test(s) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s)))
    throw invalidSourceRecord;
  return {
    street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: extra || m[3] || null, route_number: null, city_name: null,
    postal_code: null, plus_four_postal_code: null,
    county_name: 'Butler', state_code: 'OH', country_code: 'US'
  }
}

const url = 'https://propertysearch.bcohio.gov/datalets/datalet.aspx'
function rows($, table) {
  return $(table).find('tr').toArray().map(tr =>
    $(tr).children('td,th').toArray().map(td => clean($(td).text()))
  ).filter(row => row.some(Boolean))
}
function table($, prefix) {
  const found = $('table[id]').toArray().filter(t => $(t).attr('id').startsWith(prefix))
  if (found.length !== 1) throw Error('Missing or duplicate ' + prefix)
  return rows($, found[0])
}
function fields($, prefix) {
  const pairs = table($, prefix).filter(r => r[0])
  if (new Set(pairs.map(r => r[0])).size !== pairs.length || pairs.some(r => r.length !== 2))
    throw Error('Conflicting ' + prefix + ' fields')
  return Object.fromEntries(pairs)
}

function identify($, mode, pin, year, profile) {
  const line = clean($('h1 td.DataletHeaderBottom[align=right]').text())
  if (!pinPattern.test(pin) || !/^20\d{2}$/.test(year) ||
      clean($('h1 td.DataletHeaderTop[align=left]').text()) !== 'PARID: ' + pin ||
      $('#hdPin').val() !== pin || $('#hdXPin').val() !== pin ||
      $('#hdMode').val() !== mode.toUpperCase() || $('#hdJur').val() !== '000' ||
      $('#hdTaxYear').val() !== year || $('#hdCard').val() !== '1' ||
      $('a.NavArrows[title="next page"]').length)
    throw invalidSourceRecord;
  if (mode === 'profileall') {
    const parcel = fields($, 'Parcel')
    if (parcel['Parcel Id'] !== pin || parcel.Address !== line ||
        !Object.hasOwn(parcel, 'Building/Unit #') || parcel['Taxing District'] !== pin.slice(0,3))
      throw invalidSourceRecord;
    return {line, parcel, site: address(line, parcel['Building/Unit #'])}
  }
  if (line !== profile.line) throw Error('Conflicting property address')
}

const modes = ['profileall', 'residential', 'commercial', 'land', 'oby', 'sales', 'value_history', 'rate_distribution', 'tax_info_all']

function number(value) {
  if (value == null || value === '') return null
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$|^\$?\.\d+$/.test(value))
    throw Error('Invalid number ' + value)
  return Number(value.replace(/[$,]/g, ''))
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_to_' + to})
  const source = mode => 'source_http_request_' + mode
  async function emit(type, key, facts, ...sources) {
    await writeJson(key, facts)
    for (const mode of sources) await link(type + '_has_source_http_request', key, source(mode))
  }

  const captures = input.captures.captures
  if (captures.length !== modes.length) throw invalidSourceRecord;
  const pages = {}
  let profile, pin, year
  for (const mode of modes) {
    const name = mode.replaceAll('_', '-')
    const request = captures.find(c => c.name === name)?.request
    const q = request?.multiValueQueryString
    pin ??= q?.pin?.[0]
    year ??= q?.taxyr?.[0]
    if (request?.method !== 'GET' || request.url !== url || q?.mode?.join() !== mode ||
        q.pin?.join() !== pin || q.taxyr?.join() !== year || q.jur?.join() !== '000' ||
        q.UseSearch?.join() !== 'no' || Object.keys(q).length !== 5)
      throw invalidSourceRecord;
    const $ = load(await readCapture(name))
    const page = identify($, mode, pin, year, profile)
    if (page) profile = page
    pages[mode] = $
    await writeJson(source(mode), request)
    await link('source_http_request_has_source_document', source(mode), input.capture_documents[name])
    const file = 'file_' + mode
    await emit('file', file, {
      name: 'Butler County Auditor ' + pin + ' ' + mode.replaceAll('_', ' '),
      original_url: url + '?' + Object.entries(q).map(([k,v]) => k + '=' + encodeURIComponent(v[0])).join('&')
    }, mode)
  }
  const p = pages.profileall, parcel = profile.parcel
  const legal = fields(p, 'Owner and Legal')
  const dwelling = fields(p, 'Dwelling')
  const usage = {RESIDENTIAL:'Residential', COMMERCIAL:'Commercial', INDUSTRIAL:'Industrial', AGRICULTURAL:'Agricultural'}[parcel.Class]
  const use = parcel['Land Use Code**']
  const single = usage === 'Residential' && / - SINGLE FAMILY DWELLING\b/.test(use)
  const built = number(dwelling['Year Built'])
  const area = number(dwelling['Total Living Area (Sq. Ft.)'])
  if (built && (!Number.isInteger(built) || built < 1700 || built > Number(year)))
    throw invalidSourceRecord;
  const property = {
    parcel_identifier: pin, property_type: single ? 'SingleFamily' : 'LandParcel',
    property_legal_description_text: clean([legal['Legal 1'], legal['Legal 2'], legal['Legal 3']].join(' ')) || null,
    property_usage_type: usage, property_structure_built_year: built || undefined,
    livable_floor_area: area >= 10 ? String(area) : undefined,
    build_status: built ? 'Improved' : /VACANT LAND/.test(use) ? 'VacantLand' : undefined
  }
  await emit('property', 'property', property, 'profileall')
  await emit('normalized_address', 'normalized_address', profile.site, 'profileall')
  await link('property_has_address', 'property', 'normalized_address')
  for (const mode of modes) await link('property_has_file', 'property', 'file_' + mode)
  const location = {township: null, range: null, section: null, block: null}
  await emit('location', 'location', location, 'profileall')
  await link('property_has_location', 'property', 'location')

  await emit('parcel', 'parcel', {parcel_identifier: pin}, 'profileall')
  await link('property_has_parcel', 'property', 'parcel')
  const acres = number(parcel['Total Acres'])
  const [landHead, ...land] = table(pages.land, 'Land')
  if (landHead.join('|') !== 'Line Number|Land Type|Land Code|Acres|Square Feet' ||
      !land.length || land.some(r => r.length !== 5)) throw Error('Invalid land table')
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
    lot_condition_issues: null
  }
  if (acres) {
    lot.lot_size_acre = acres
    lot.lot_type = acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
  }
  if (land.every(row => number(row[4]) > 0)) {
    lot.lot_area_sqft = land.reduce((sum, row) => sum + number(row[4]), 0)
    if (acres && Math.abs(acres * 43560 - lot.lot_area_sqft) > 5 + land.length)
      throw invalidSourceRecord;
  }
  const lotSources = ['profileall', 'land']
  if (pages.oby('table[id^="Other Building"]').length) {
    const [columns, ...items] = table(pages.oby, 'Other Building')
    if (columns.join('|') !== 'Code|Year Built|Effective Year|Condition|Area') throw invalidSourceRecord;
    const fences = items.filter(r => r[0].includes('FENCE'))
    if (fences.length && fences.every(row => row[0] === 'FENCE CHAIN LINK')) {
      lot.fencing_type = 'ChainLink'
      lotSources.push('oby')
    }
  }
  if (acres || lot.lot_area_sqft || lot.fencing_type) {
    await emit('lot', 'lot', lot, ...lotSources)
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
    pool_water_quality: null
  }
  async function layout(key, facts, mode, parent) {
    await emit('layout', key, {...empty, ...facts}, mode)
    await link('property_has_layout', 'property', key)
    if (parent) await link('layout_has_layout', parent, key)
  }
  const res = pages.residential
  if (res('#Building').length || built) {
    const card = fields(res, 'Building')
    if (card.Card !== '1' || Object.entries(dwelling).some(([k,v]) => card[k] !== v))
      throw Error('Dwelling disagrees with residential card')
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
    structural_damage_indicators: null
  }
    structure.number_of_stories = number(card.Stories)
    structure.architectural_style_type = {RANCH:'Ranch',COLONIAL:'Colonial',TUDOR:'Tudor'}[card.Style] || null
    structure.exterior_wall_material_primary = {BRICK:'Brick',STUCCO:'Stucco',VINYL:'Vinyl Siding'}[card.Construction] || null
    structure.foundation_type = {FULL:'Full Basement',PARTIAL:'Partial Basement',CRAWL:'Crawl Space'}[card.Basement] || null
    if (card.Basement !== 'NONE') structure.finished_basement_area = number(card['Finished Basement (Sq. Ft.)**'])
    await emit('structure', 'structure', structure, 'residential')
    await link('property_has_structure', 'property', 'structure')
    await layout('layout', {space_type:'Building', is_exterior:false, is_finished:true, space_type_index:'1', building_number:1,
      built_year:built || undefined, livable_area_sq_ft:area || undefined}, 'residential')
    await link('layout_has_structure', 'layout', 'structure')
    let index = 0
    async function room(type, size) {
      ++index
      await layout('layout_room_' + index, {space_type:type, space_type_index:'1.' + index,
        building_number:1, is_exterior:false, is_finished:type !== 'Basement', size_square_feet:size || null}, 'residential', 'layout')
    }
    for (const [label,type] of Object.entries({Bedrooms:'Bedroom','Full Baths':'Full Bathroom','Half Baths':'Half Bathroom / Powder Room'})) {
      const count = number(card[label])
      if (count != null && (!Number.isInteger(count) || count > 100)) throw Error('Invalid room count')
      for (let i = 0; i < count; i++) await room(type)
    }
    if (structure.foundation_type?.includes('Basement') && structure.finished_basement_area === 0) await room('Basement')
    const above = number(card['Above Grade Living Area (Sq. Ft.)'])
    if (above) await room('Living Area', above)
    const factors = fields(res, 'Factors')
    const services = [factors['Utility 1'],factors['Utility 2'],factors['Utility 3']]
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
    if (services.includes('WELL')) utility.water_source_type = 'Well'
    if (services.includes('SEPTIC')) utility.sewer_type = 'Septic'
    utility.heating_fuel_type = {OIL:'Oil',ELECTRIC:'Electric',PROPANE:'Propane','NATURAL GAS':'NaturalGas'}[card['Fuel Type']]
    if (Object.values(utility).some(Boolean)) {
      await emit('utility', 'utility', utility, 'residential')
      await link('property_has_utility', 'property', 'utility')
      await link('layout_has_utility', 'layout', 'utility')
    }
  }
  const owner = clean(legal['Owner 1'] + ' ' + legal['Owner 2'])
  if (owner) await party(owner, 'owner', 'property')
  async function party(text, label, target, source = 'profileall') {
    const business = /\b(?:LLC|LTD|INC|CORP|COMPANY|ASSOCIATION)\.?$/.test(text) && !/[&@]/.test(text)
    const person = /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]))?$/.exec(text)
    if (!business && (!person || /\b(?:TR|TRUST|TRUSTEE|LLC|LTD|BANK|INC|CO|ASSOCIATION|CORP|COMPANY|ESTATE|HEIRS|AND|OR|ET AL|CITY|STATE|DEPARTMENT|UNITED STATES|SECRETARY|SURV)\b/.test(text))) return
    const type = business ? 'company' : 'person'
    const key = type + '_' + label
    const title = s => s[0] + s.slice(1).toLowerCase()
    await emit(type, key, business ? {name: text, sunbiz_document_number: null} : {
      last_name: title(person[1]), first_name: title(person[2]), middle_name: person[3] || null,
      prefix_name: null, suffix_name: null, birth_date: null, us_citizenship_status: null, veteran_status: null
    }, source)
    if (target === 'property') await link(type + '_has_property', key, target)
    else await link('sales_history_has_' + type, target, key)
  }

  function grids($) {
    return $('[id^=datalet_div_] table[id]').toArray().map(t => rows($, t)).filter(r => r.length)
  }
  const taxPage = pages.tax_info_all
  const taxClass = table(taxPage, 'Tax Summary')
  if (taxClass.length !== 2 || taxClass[1][0] !== pin || taxClass[1][1].toUpperCase() !== parcel.Class)
    throw invalidSourceRecord;
  const annual = new Map(), charges = new Map()
  for (const [header, ...ledger] of grids(taxPage)) {
    if (header[0] !== 'Tax Year') continue
    const total = ledger.pop()
    if (header.join('|') !== 'Tax Year|Action|Code|Date|Project #|1st Half|2nd half|Prior Year' ||
        !ledger.length || total[0] !== 'Total:') throw invalidSourceRecord;
    const balance = [0,0,0]
    const cents = s => Math.round(number(s.replace(/^-/, '')) * 100) * (s.startsWith('-') ? -1 : 1)
    for (const row of ledger) {
      const [yr, action, code] = row
      if (row.length !== 8 || !/^20\d{2}$/.test(yr) || yr > year) throw invalidSourceRecord;
      const amounts = row.slice(5).map(cents)
      amounts.forEach((v,j) => balance[j] += v)
      // Auditor tax codes distinguish DUP charges, ADJ adjustments, payments,
      // and separate project assessments. Do not use the outstanding balance.
      if (action === 'PAY' || ['SAC','SAI','SAP','PEN','INT'].includes(code)) continue
      if (!annual.has(yr)) annual.set(yr, {net: 0, base: 0, supported: true})
      const entry = annual.get(yr)
      const halves = amounts[0] + amounts[1]
      // On delinquent rolls Prior Year may repeat the two halves, or
      // carry the entire charge when the current halves are both zero.
      if (!['DUP','ADJ'].includes(action) || !['ADJ','HRB','RLB','HOM','ICC'].includes(code) ||
          (amounts[2] && halves && amounts[2] !== halves) || !row[5] || !row[6]) entry.supported = false
      if (action === 'DUP' && code === 'ADJ') entry.base++
      entry.net += halves || amounts[2]
    }
    if (balance.some((v,j) => cents(total[5+j]) !== v)) throw Error('Tax ledger does not balance')
  }
  for (const [y, entry] of annual) {
    if (entry.base > 1) throw Error('Repeated tax roll charge')
    if (entry.supported && entry.base && entry.net >= 0) charges.set(y, entry.net / 100)
  }

  const current = fields(p, 'Current Value')
  const currentYear = current['Assessed Tax Year']
  const [head, ...values] = grids(pages.value_history).find(t => t[0][0] === 'Taxyr') || []
  if (head?.join('|') !== 'Taxyr|Land Value|Building Value|Total Appraised Value|Land (35%)|Building (35%)|35% Total Assessed|CAUV' ||
      !values.length || !values.some(r => r[0] === currentYear))
    throw Error('Missing appraisals')
  const [columns, ...rates] = table(pages.rate_distribution, 'Current Tax Distribution')
  const total = rates.pop()
  const rate = number(parcel['Effective Tax Rate'])
  if (columns.join('|') !== 'Authority|Levy|Year Levied|Gross Tax Rate|Effective Tax Rate|Total Taxes' ||
      total[1] !== 'TOTAL:' || number(total[4]) !== rate || number(total[3]) !== number(parcel['Gross Tax Rate']))
    throw invalidSourceRecord;
  let last
  for (const row of values) {
    const y = row[0]
    const [land, building, appraised, assessedLand, assessedBuilding, assessed, ag] = row.slice(1).map(number)
    if (row.length !== 8 || !/^20\d{2}$/.test(y) || y > year || (last && y >= last) ||
        row.slice(1,7).some(s => !s) || land + building !== appraised || assessedLand + assessedBuilding !== assessed)
      throw invalidSourceRecord;
    last = y
    const refs = ['value_history']
    const isCurrent = y === currentYear
    if (isCurrent || p('table[id="' + y + ' Value"]').length) {
      const v = isCurrent ? current : fields(p, y + ' Value')
      const labels = ['Land (100%)','Building (100%)','Total Value (100%)','Land (35%)','Building (35%)','Assessed Total (35%)','CAUV']
      // For CAUV land the profile uses the agricultural basis while
      // Value History explicitly reports full appraised land and total.
      const expected = [ag || land, building, (ag || land) + building, assessedLand, assessedBuilding, assessed, ag]
      if (v['Assessed Tax Year'] !== y || labels.some((k,i) => number(v[k]) !== expected[i]))
        throw invalidSourceRecord;
      refs.push('profileall')
    }
    if (isCurrent) refs.push('rate_distribution')
    if (charges.has(y)) refs.push('tax_info_all')
    const key = 'tax_' + y
    await emit('tax', key, {
      tax_year: Number(y), property_land_amount: land, property_building_amount: building,
      property_market_value_amount: appraised, property_assessed_value_amount: assessed,
      agricultural_valuation_amount: ag, millage_rate: isCurrent ? rate : undefined,
      yearly_tax_amount: charges.get(y), monthly_tax_amount: null, period_start_date: null, period_end_date: null
    }, ...refs)
    await link('property_has_tax', 'property', key)
  }

  const authorities = [...new Set(rates.map(row => row[0]).filter(Boolean))]
  for (const [i, name] of authorities.entries()) {
    const category = name === 'BUTLER COUNTY' ? 'County' : / (CSD|LSD|JVSD|EVSD)$/.test(name) ? 'School District' :
      /LIBRARY DISTRICT$/.test(name) ? 'Library District' : null
    const currentKey = 'tax_' + currentYear

    const key = 'tax_jurisdiction_' + i
    await emit('tax_jurisdiction', key, {jurisdiction_name: name, jurisdiction_type: category}, 'rate_distribution')
    await link('tax_has_tax_jurisdiction', currentKey, key)
  }

  const [header, ...history] = table(pages.sales, 'Transfers')
  const [short, ...summary] = table(p, 'Transfers')
  if (header.join('|') !== 'Date|Type|Sale Amount|Trans #|Seller|Buyer' ||
      short.join('|') !== 'Date|Sale Amount' || !history.length || !summary.length ||
      summary.length > history.length) throw invalidSourceRecord;
  const seen = new Set()
  let previous
  for (const [i, row] of history.entries()) {
    const [date, , amount, transfer, , buyer] = row
    const [day, mon, y] = date.split('-')
    const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(mon) + 1
    const iso = y + '-' + String(month).padStart(2, '0') + '-' + day
    if (row.length !== 6 || !/^\d\d-[A-Z]{3}-\d{4}$/.test(date) ||
        new Date(iso).toISOString().slice(0,10) !== iso || iso < '1800-01-01' ||
        iso === '1899-12-30' || y > year || (previous && iso > previous) ||
        seen.has(date + '|' + transfer)) throw invalidSourceRecord;
    seen.add(date + '|' + transfer)
    previous = iso
    if (summary[i] && (summary[i][0] !== date || number(summary[i][1]) !== number(amount)))
      throw invalidSourceRecord;
    // Trans # denotes the transfer, not a recorder instrument. Neither
    // table establishes the parcel count or the allocation of consideration.
    const key = 'sales_history_' + (i+1)
    await emit('sales_history', key, {ownership_transfer_date: iso}, 'sales', ...(summary[i] ? ['profileall'] : []))
    await link('property_has_sales_history', 'property', key)
    await party(buyer, 'buyer_' + (i+1), key, 'sales')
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
