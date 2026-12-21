import {load} from 'cheerio'
const clean = s => String(s ?? '').trim().replace(/\s+/g, ' ')
function address(street, locality) {
  const line = clean(street).toUpperCase()
  const city = /^([A-Z][A-Z .'-]*) OH (\d{5})(?:[- ](\d{4}))?$/.exec(clean(locality).toUpperCase())
  const match = /^([1-9]\d*[A-Z]?) ([A-Z0-9 .'-]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!city || !/^4[3-5]\d{3}$/.test(city[2]) || !match ||
      /\b(?:NO ADDRESS|NO NAME|NO SITUS|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|NOT AVAILABLE|TBD|UNKNOWN|UNK|NONE|UNNAMED|UNDETERMINED|PENDING|NULL|NA|VACANT|MULTIPLE|VARIOUS|TEST|ADDRESS|PO BOX|SITUS)\b/.test(line + ' ' + city[1]) ||
      (match[3] && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(match[3]) || /^0+$/.test(match[3]))))
    throw invalidSourceRecord;
  const words = match[2].split(' ')
  const dir = /^(N|E|S|W|NE|NW|SE|SW)$/
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pkwy Pl Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Ctr'.split(' ')
  const suffix = words.at(-1) === 'CENTER' ? 'Ctr' : suffixes.find(s => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unrecognized street suffix or unit')
  words.pop()
  const pre = dir.test(words[0]) ? words.shift() : null
  if (!words.length || words.some(w => !/[A-Z]/.test(w) || dir.test(w) ||
      /^(AND|OR|APT|UNIT|SUITE|STE|BLDG|LOT|RM|FLOOR)$/.test(w)))
    throw invalidSourceRecord;
  return {
    street_number: match[1], street_name: words.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: match[3] || null, route_number: null, city_name: city[1],
    state_code: 'OH', county_name: 'Lucas', country_code: 'US',
    postal_code: city[2], plus_four_postal_code: city[3] || null
  }
}
const url = 'https://icare.co.lucas.oh.us/LucasCare/datalets/datalet.aspx'
function query(pin, year, mode) {
  return {mode:[mode], UseSearch:['no'], pin:[pin], jur:['048'], taxyr:[year]}
}
function rows($, table) {
  return $(table).find('tr').toArray().map(tr =>
    $(tr).children('td,th').toArray().map(td => clean($(td).text()))
  ).filter(row => row.some(Boolean))
}
function table($, title, optional = false) {
  const matches = $('table[id]').toArray().filter(t => $(t).attr('id') === title)
  if (!matches.length && optional) return []
  if (matches.length !== 1) throw Error('Expected one table for ' + title)
  return rows($, matches[0])
}
function fields($, title) {
  const result = {}
  for (const [label, value] of table($, title)) {
    if (!label) continue
    if (Object.hasOwn(result, label)) throw Error('Duplicate field ' + label)
    result[label] = value
  }
  return result
}
function identify($, pin, year, mode, profile, card) {
  const header = selector => $('h1 td.' + selector).toArray().map(td => clean($(td).text()))
  const [roll, street, status] = header('DataletHeaderBottom[align=right]')
  const assessor = clean($('h1 td.DataletHeaderTop[align=right]').text())
  if (!/^\d{7}$/.test(pin) || !/^20\d\d$/.test(year) ||
      ['hdPin','hdXPin'].some(k => $('#' + k).val() !== pin) ||
      $('#hdMode').val() !== mode.toUpperCase() || $('#hdTaxYear').val() !== year ||
      $('#hdJur').val() !== '048' || $('#hdXJur').val() !== '048' || $('#hdCard').val() !== String(card) ||
      clean($('h1 td.DataletHeaderTop[align=left]').text()) !== 'PARCEL ID: ' + pin ||
      !/^ASSESSOR#: \d+$/.test(assessor) || roll !== 'ROLL: RP_OH' || status !== 'STATUS: Active' ||
      !header('DataletHeaderBottom[align=left]').includes('TAX YEAR: ' + year) ||
      /system encountered a problem/i.test($('body').text()))
    throw invalidSourceRecord;
  if (mode !== 'summary') {
    if (profile.street !== street || profile.assessor !== assessor) throw invalidSourceRecord;
    return profile
  }
  const summary = table($, 'Summary - General')
  const data = fields($, 'Summary - General')
  const i = summary.findIndex(row => row[0] === 'Property Address')
  if (i < 0 || data['Property Address'] !== street || summary[i+1]?.[0] !== '' ||
      summary[i+2]?.[0] !== 'Mailing Address') throw invalidSourceRecord;
  return {street, assessor, data, site: address(street, summary[i+1][1])}
}
const modes = ['summary', 'transfers', 'values', 'currenttaxes', 'priortaxes', 'land', 'attributes', 'commercial', 'attributes_buildinginfo2']

function nextCard($, pin, year, mode, card) {
  const next = $('a.NavArrows[title="next page"]')
  if (!next.length) return null
  const href = next.attr('href') || ''
  const prefix = '../datalets/datalet.aspx?mode=' + mode + '&UseSearch=no&pin=' + pin +
    '&jur=048&taxyr=' + year + '&card=' + (card + 1)
  const nav = /^&item=(\d+)&State=([\d|]+)&items=(\d+)$/.exec(href.slice(prefix.length))
  if (card >= 100 || next.length !== 1 || !href.toLowerCase().startsWith(prefix.toLowerCase()) || !nav)
    throw Error('Unrecognized Auditor pagination on ' + mode)
  return {card:[String(card + 1)], item:[nav[1]], State:[nav[2]], items:[nav[3]]}
}
function number(text) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) throw Error('Invalid numeric field: ' + text)
  return Number(text.replaceAll(',', ''))
}
async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const link = (type, from, to) => writeRelationship({type, from, to, name:'rel_' + from + '_' + to})
  const source = key => 'source_http_request_' + key
  async function emit(type, key, facts, ...sources) {
    await writeJson(key, facts)
    for (const ref of new Set(sources)) await link(type + '_has_source_http_request', key, source(ref))
  }
  const captures = input.captures.captures
  const pages = {}, files = []
  let profile, pin, year
  for (const mode of modes) {
    let extra = {}
    pages[mode] = []
    for (let card = 1; extra; card++) {
      const key = mode + (card > 1 ? '_' + card : '')
      const name = key.replaceAll('_','-')
      const request = captures.find(c => c.name === name)?.request
      const q = request?.multiValueQueryString
      pin ??= q?.pin?.[0]
      year ??= q?.taxyr?.[0]
      const expected = {...query(pin, year, mode), ...extra}
      if (request?.method !== 'GET' || request.url !== url || !q ||
          Object.keys(q).length !== Object.keys(expected).length ||
          Object.entries(expected).some(([k,v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
        throw Error('Missing or conflicting request for ' + name)
      const $ = load(await readCapture(name))
      profile = identify($, pin, year, mode, profile, card)
      pages[mode].push({$, key})
      extra = nextCard($, pin, year, mode, card)
      await writeJson(source(key), request)
      await link('source_http_request_has_source_document', source(key), input.capture_documents[name])
      const file = 'file_' + key
      await emit('file', file, {
        name:'Lucas County Auditor ' + pin + ' ' + key.replaceAll('_',' '),
        original_url:url + '?' + Object.entries(q).map(([k,v]) => k + '=' + encodeURIComponent(v[0])).join('&')
      }, key)
      files.push(file)
    }
  }
  if (files.length !== captures.length) throw invalidSourceRecord;
  const summary = pages.summary[0].$
  const {data, site} = profile
  const legal = data['Legal Desc.'] || null
  const property = {
    parcel_identifier:pin, property_type:'LandParcel', property_legal_description_text:legal,
    property_usage_type: {COMMERCIAL:'Commercial', INDUSTRIAL:'Industrial', AGRICULTURAL:'Agricultural',
      RESIDENTIAL:'Residential'}[data.Class],
    zoning: data['Zoning Code']?.split(' - ')[0] || undefined
  }
  if (/ - OFFICE (?:BUILDING|BULD) /.test(data['Land Use'])) property.property_usage_type = 'OfficeBuilding'
  if (/EXEMPT PROPERTY OWNED BY MUNICIPALS$/.test(data['Land Use'])) property.property_usage_type = 'GovernmentProperty'
  const refs = ['summary']
  if (/VACANT LAND/.test(data['Land Use']) && table(summary, 'Summary - Values')[2]?.[2] === '0') property.build_status = 'VacantLand'
  const commercial = pages.commercial[0].$
  if (table(commercial, 'Commercial Attributes', true).length) {
    const card = fields(commercial, 'Commercial Attributes')
    if (pages.commercial.length !== 1 || card.Card !== '1' || card['Building Number'] !== '1')
      throw Error('Ambiguous commercial building')
    for (const [label, key] of [['Year Built','property_structure_built_year'],['Effective Year Built','property_effective_built_year']]) {
      if (!card[label]) continue
      if (!/^\d{4}$/.test(card[label]) || card[label] < '1700' || card[label] > year)
        throw invalidSourceRecord;
      property[key] = Number(card[label])
    }
    // A structure code can describe a different use from the land-use label.
    if (property.property_usage_type === 'OfficeBuilding' && /WAREHOUSE/.test(card['Structure Code/Description']))
      property.property_usage_type = data.Class === 'COMMERCIAL' ? 'Commercial' : undefined
    const area = number(card['Gross Building Area (GBA)'])
    if (area >= 10) property.total_area = String(area)
    if (card.Units && /^[1-9]\d*$/.test(card.Units)) property.number_of_units = Number(card.Units)
    if (property.property_structure_built_year || area) property.build_status = 'Improved'
    refs.push('commercial')
  }
  await emit('property', 'property', property, ...refs)
  await emit('normalized_address', 'normalized_address', site, 'summary')
  await link('property_has_address', 'property', 'normalized_address')
  for (const file of files) await link('property_has_file', 'property', file)
  const lotNumber = /\bLOT (\d+[A-Z]?(?: \d+\/\d+)?)\b/.exec(legal)?.[1]
  await emit('location', 'location', {township:null, range:null, section:null, block:null,
    lot: lotNumber && !/\bLOTS\b|\bLOT .*\bLOT |\bLOT \d+ (?:TO|AND|&)/.test(legal) ? lotNumber : null}, 'summary')
  await link('property_has_location', 'property', 'location')
  if (refs.includes('commercial')) {
    const [heading, ...sections] = table(commercial, 'Summary of Interior/Exterior Data', true)
    if (heading && heading.join('|') !== 'Card|Line Number|Section|From Floor|To Floor|Area')
      throw invalidSourceRecord;
    const floors = new Set()
    let complete = true
    for (const [card,,,first,last] of sections) {
      if (card !== '1') throw Error('Commercial card mismatch')
      if (/^B\d+$/.test(first) && first === last) continue
      if (!/^[1-9]\d?$/.test(first) || !/^[1-9]\d?$/.test(last) || Number(last) < Number(first)) {
        complete = false
        break
      }
      for (let floor = Number(first); floor <= Number(last); floor++) floors.add(floor)
    }
    if (complete && floors.size && floors.size === Math.max(...floors)) {
      const structure = {
        architectural_style_type:null,
        attachment_type:null,
        exterior_wall_material_primary:null,
        exterior_wall_material_secondary:null,
        exterior_wall_condition:null,
        exterior_wall_insulation_type:null,
        flooring_material_primary:null,
        flooring_material_secondary:null,
        subfloor_material:null,
        flooring_condition:null,
        interior_wall_structure_material:null,
        interior_wall_surface_material_primary:null,
        interior_wall_surface_material_secondary:null,
        interior_wall_finish_primary:null,
        interior_wall_finish_secondary:null,
        interior_wall_condition:null,
        roof_covering_material:null,
        roof_underlayment_type:null,
        roof_structure_material:null,
        roof_design_type:null,
        roof_condition:null,
        roof_age_years:null,
        gutters_material:null,
        gutters_condition:null,
        roof_material_type:null,
        foundation_type:null,
        foundation_material:null,
        foundation_waterproofing:null,
        foundation_condition:null,
        ceiling_structure_material:null,
        ceiling_surface_material:null,
        ceiling_insulation_type:null,
        ceiling_height_average:null,
        ceiling_condition:null,
        exterior_door_material:null,
        interior_door_material:null,
        window_frame_material:null,
        window_glazing_type:null,
        window_operation_type:null,
        window_screen_material:null,
        primary_framing_material:null,
        secondary_framing_material:null,
        structural_damage_indicators:null
      }
      structure.number_of_stories = floors.size
      await emit('structure', 'structure', structure, 'commercial')
      await link('property_has_structure', 'property', 'structure')
    }
  }
  await emit('parcel', 'parcel', {parcel_identifier:pin}, 'summary')
  await link('property_has_parcel','property','parcel')
  const companyName = name => /\b(?:LLC|LTD|INC|CORP|CORPORATION|COMPANY|ASSOCIATION)\.?$/.test(name) &&
    !/\b(?:ET AL|TRUSTEE|AND OTHERS|C\/O)\b/.test(name)
  const general = table(summary, 'Summary - General')
  const ownerIndex = general.findIndex(r => r[0] === 'Owner')
  const owner = general[ownerIndex+1]?.[0] === '' && general[ownerIndex+2]?.[0] === 'Property Address' ?
    clean(data.Owner + ' ' + general[ownerIndex+1][1]) : data.Owner
  if (ownerIndex >= 0 && companyName(owner)) {
    await emit('company', 'company_owner', {name:owner, sunbiz_document_number:null}, 'summary')
    await link('company_has_property', 'company_owner', 'property')
  }
  const service = data['Water and Sewer'] || ''
  const utility = {
    cooling_system_type:null,
    heating_system_type:null,
    public_utility_type:null,
    sewer_type:null,
    water_source_type:null,
    plumbing_system_type:null,
    plumbing_system_type_other_description:null,
    electrical_panel_capacity:null,
    electrical_wiring_type:null,
    hvac_condensing_unit_present:null,
    electrical_wiring_type_other_description:null,
    solar_panel_type:null,
    solar_panel_type_other_description:null,
    smart_home_features:null,
    smart_home_features_other_description:null,
    hvac_unit_condition:null,
    hvac_unit_issues:null
  }
  if (/CITY WATER/.test(service)) utility.water_source_type = 'Public'
  if (/CITY SEWER/.test(service)) utility.sewer_type = 'Public'
  if (/\bWELL\b/.test(service)) utility.water_source_type = 'Well'
  if (/\bSEPTIC\b/.test(service)) utility.sewer_type = 'Septic'
  if (utility.water_source_type || utility.sewer_type) {
    await emit('utility', 'utility', utility, 'summary')
    await link('property_has_utility', 'property', 'utility')
  }
  const land = pages.land[0].$
  const totals = fields(land, 'Land Totals')
  const sqft = number(totals['Total Calculated Square Feet'])
  const acres = number(totals['Total Calculated Acres'].replace(/^\./, '0.'))
  const lot = {
    lot_type:null,
    lot_length_feet:null,
    lot_width_feet:null,
    lot_area_sqft:null,
    landscaping_features:null,
    view:null,
    fencing_type:null,
    fence_height:null,
    fence_length:null,
    driveway_material:null,
    driveway_condition:null,
    lot_condition_issues:null
  }
  const lotSources = ['land']
  const [landHead, ...lines] = table(land, 'Land Line Summary')
  if (landHead[0] !== 'Line #' || lines.length !== pages.land.length)
    throw Error('Incomplete land line details')
  for (const [i, page] of pages.land.entries()) {
    const detail = fields(page.$, 'Land Line Details (Use Arrows at Right to View Highlighted Row Information)')
    if (detail['Line #'] !== lines[i][0] || detail['Square Feet'] !== lines[i][3] ||
        detail.Acres !== lines[i][4] || detail['Actual Frontage'] !== lines[i][6])
      throw Error('Conflicting land lines')
    if (lines.length !== 1) continue
    // Only actual dimensions on a single line describe the whole lot.
    for (const [label, key] of [['Actual Frontage','lot_length_feet'], ['Actual Depth','lot_width_feet']]) {
      if (detail[label] && Number.isInteger(Number(detail[label])) && Number(detail[label]) >= 1)
        lot[key] = Number(detail[label])
    }
  }
  if (sqft > 0) lot.lot_area_sqft = sqft
  if (acres > 0) lot.lot_size_acre = acres
  if (sqft || acres) lot.lot_type = (sqft ? sqft > 10890 : acres > 0.25) ?
    'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
  const [head, ...extras] = table(pages.attributes_buildinginfo2[0].$, 'Outbuildings', true)
  if (head && head.join('|') !== 'Description|Wall Type|Condition|Area|Year') throw invalidSourceRecord;
  const paving = extras.filter(r => r[0].startsWith('PAVING - '))
  if (paving.length === 1 && paving[0][3]) {
    const type = {'PAVING - ASPHALT':'Asphalt', 'PAVING - CONCRETE':'Concrete'}[paving[0][0]]
    if (type) {
      lot.paving_type = type
      lot.paving_area_sqft = number(paving[0][3])
      lotSources.push('attributes_buildinginfo2')
    }
  }
  if (sqft || acres || lot.paving_type) {
    await emit('lot', 'lot', lot, ...lotSources)
    await link('property_has_lot', 'property', 'lot')
  }
  const transfers = pages.transfers
  const [header, ...history] = table(transfers[0].$, 'Transfer Listing')
  const latest = fields(summary, 'Summary - Most Recent Sale')
  if (header?.join('|') !== 'Transfer Date|Price|Trans#|Seller|Buyer|Instrument' ||
      history.length !== transfers.length || !history.length) throw invalidSourceRecord;
  const seen = new Set()
  let previous
  for (const [i,row] of history.entries()) {
    const {$, key} = transfers[i]
    const [date, price, instrument, seller, buyer, kind] = row
    const [day, month, y] = date.split('-')
    const mo = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(month) + 1
    const iso = y + '-' + String(mo).padStart(2,'0') + '-' + day
    if (row.length !== 6 || !/^\d\d-[A-Z]{3}-\d{4}$/.test(date) ||
        new Date(iso).toISOString().slice(0,10) !== iso || iso < '1800-01-01' ||
        iso === '1899-12-30' || iso > new Date().toISOString().slice(0,10) ||
        (previous && iso > previous) || seen.has(date + '|' + instrument) ||
        JSON.stringify(table($, 'Transfer Listing')) !== JSON.stringify([header, ...history]))
      throw invalidSourceRecord;
    seen.add(date + '|' + instrument)
    previous = iso
    const detail = fields($, 'Transfer Details')
    if (detail['Transfer #'] !== instrument || detail['Sales Date'] !== date ||
        detail['Sale Amount'] !== price || detail['Purchaser (Grantee)'] !== buyer ||
        detail['Seller(Grantor)'] !== seller ||
        (!i && (latest.Deed !== instrument || latest['Sales Date'] !== date || latest['Sale Amount'] !== price)))
      throw invalidSourceRecord;
    // Transfer cards put the directional after the suffix. Verify the same
    // street and unit without replacing the current summary's address.
    const detailRows = table($, 'Transfer Details')
    const at = detailRows.findIndex(r => r[0] === 'Property Address')
    if (at < 0 || detailRows[at+1]?.[0] !== '') throw Error('Missing transfer situs')
    const other = address(detail['Property Address'], detailRows[at+1][1])
    const direction = a => a.street_pre_directional_text || a.street_post_directional_text
    if (['street_number','street_name','street_suffix_type','unit_identifier','city_name','postal_code','plus_four_postal_code']
      .some(k => other[k] !== site[k]) || direction(site) !== direction(other) ||
      (other.street_pre_directional_text && other.street_post_directional_text))
      throw invalidSourceRecord;
    const facts = {ownership_transfer_date:iso}
    const amount = price ? number(price.replace(/^\$/, '')) : null
    if (amount > 0 && detail['Number of Parcels'] === '1' &&
        !/MULTI|BULK|PACKAGE|ADDITIONAL PARCEL|OTHER PARCEL/i.test(detail['Note 1'] + ' ' + detail['Note 2']))
      facts.purchase_price_amount = amount
    const sale = 'sales_history_' + (i+1)
    await emit('sales_history', sale, facts, key, 'transfers', ...(!i ? ['summary'] : []))
    await link('property_has_sales_history', 'property', sale)
    const types = {'QC-QUIT CLAIM DEED':'Quitclaim Deed', "SD-SHERIFF'S DEED":"Sheriff's Deed", 'WD-WARRANTY DEED':'Warranty Deed', 'LW-LIMITED (SPECIAL) WARRANTY DEED':'Special Warranty Deed'}
    if (instrument && /^\d+$/.test(instrument) && !/^0+$/.test(instrument) && !/AFFIDAVIT|EASEMENT/.test(kind)) {
      const deed = 'deed_' + (i+1)
      await emit('deed', deed, {instrument_number:instrument, deed_type:types[kind]}, key)
      await link('sales_history_has_deed', sale, deed)
      await link('deed_has_file', deed, 'file_' + key)
    }
    if (companyName(buyer) && !/AFFIDAVIT|EASEMENT/.test(kind)) {
      const company = 'company_buyer_' + (i+1)
      await emit('company', company, {name:buyer, sunbiz_document_number:null}, key)
      await link('sales_history_has_company', sale, company)
    }
  }
  const values = pages.values[0].$
  const current = table(values, 'Summary - Values')
  if (JSON.stringify(current) !== JSON.stringify(table(summary, 'Summary - Values')) ||
      current[0].join('|') !== '|35% Values|100% Values|35% Roll|100% Roll' ||
      current.slice(1).map(r => r[0]).join('|') !== 'Land|Building|Total')
    throw Error('Conflicting current values')
  const records = new Map()
  function add(y, facts, ...sources) {
    if (!/^(?:19|20)\d\d$/.test(y) || y > year) throw invalidSourceRecord;
    const key = JSON.stringify([y, facts])
    if (!records.has(key)) records.set(key, {facts:{tax_year:Number(y), property_building_amount:null,
      monthly_tax_amount:null, period_start_date:null, period_end_date:null, ...facts}, sources:new Set()})
    for (const source of sources) records.get(key).sources.add(source)
  }
  function amounts([land, building, total]) {
    if (land + building !== total) throw Error('Inconsistent valuation')
    return {property_land_amount:land, property_building_amount:building, property_market_value_amount:total}
  }
  function assessed([land, building, total]) {
    if (land + building !== total) throw Error('Inconsistent assessment')
    return {property_assessed_value_amount:total}
  }
  const column = i => current.slice(1).map(r => number(r[i]))
  const roll = column(3)
  if (roll[0] + roll[1] !== roll[2]) throw Error('Conflicting roll')
  add(year, {...amounts(column(2)), ...assessed(column(1))}, 'summary', 'values')
  function valueChanges(label, prior = false) {
    const [head, ...changes] = table(values, 'Value Change History (' + label + ')' + (prior ? ' - Prior to 2014' : ''), true)
    if (!head) return []
    if (head.join('|') !== 'Land|Building|Total|' + (prior ? 'Year' : 'Tax Year') + '|Reason|Change Date|Class / Use' ||
        changes.some(row => row.length !== 7)) throw invalidSourceRecord;
    return changes
  }
  // Pair the two bases only within the same dated change. Keep distinct revisions.
  const market = valueChanges('100%'), assessedRows = valueChanges('35%')
  if (market.length !== assessedRows.length) throw Error('Incomplete assessment history')
  for (const [i,row] of market.entries()) {
    const other = assessedRows[i]
    if (row.slice(3).join('|') !== other.slice(3).join('|')) throw invalidSourceRecord;
    add(row[3], {...amounts(row.slice(0,3).map(number)), ...assessed(other.slice(0,3).map(number))}, 'values')
  }
  for (const row of valueChanges('35%', true)) add(row[3], assessed(row.slice(0,3).map(number)), 'values')
  // Only net general tax is attributable to the tax year. Payments, special
  // assessments and prior delinquencies are separately itemized by the Auditor.
  const years = new Set()
  for (const mode of ['currenttaxes','priortaxes']) {
    const $ = pages[mode][0].$
    const ledgers = $('table[id]').toArray().map(t => rows($,t)).filter(t => t[0]?.[1] === '1st Half')
    if (!ledgers.length || (mode === 'currenttaxes' && ledgers.length !== 1)) throw Error('Missing tax ledger')
    for (const grid of ledgers) {
      const y = /^Tax Year (\d{4}):$/.exec(grid[1][0])?.[1]
      const lines = grid.filter(r => r[0] === 'Net General:')
      if (!y || years.has(y) || (mode === 'currenttaxes') !== (y === year) ||
          grid[0][2] !== '2nd Half' || lines.length !== 1) throw invalidSourceRecord;
      years.add(y)
      const halves = lines[0].slice(1,3)
      if (halves.every(v => v === 'TBD')) continue
      const adjustments = grid.filter(r => r[0] === 'Adjustment General:')
      if (adjustments.length !== 1) throw Error('Missing or duplicate general adjustment')
      const signedCents = v => (v.startsWith('-') ? -1 : 1) * Math.round(number(v.replace(/^-/, '')) * 100)
      const net = [...halves, ...adjustments[0].slice(1,3)].reduce((a,v) => a + signedCents(v),0) / 100
      if (net < 0) throw Error('Negative annual charge')
      const sameYear = [...records.values()].filter(r => r.facts.tax_year === Number(y))
      // Do not assign an annual charge to one of several competing revisions.
      if (sameYear.length !== 1) add(y, {yearly_tax_amount:net}, mode)
      else {
        sameYear[0].facts.yearly_tax_amount = net
        sameYear[0].sources.add(mode)
      }
    }
  }
  for (const [i,{facts, sources}] of [...records.values()].entries()) {
    const key = 'tax_' + i
    await emit('tax', key, facts, ...sources)
    await link('property_has_tax', 'property', key)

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
