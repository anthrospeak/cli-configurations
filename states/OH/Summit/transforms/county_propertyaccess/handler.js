import { load } from 'cheerio'
const valid = id => typeof id === 'string' && /^[0-9]{7}$/.test(id) && !/^0+$/.test(id)
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const invalid = /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|NONE|NULL|NO NAME|NO ADDRESS|NO SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TBA|TEST|N\/?A|PO BOX|ADDRESS|UNAVAILABLE|UNDEFINED|REDACTED|UNDETERMINED)\b/
function address(line, unit) {
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && inline !== unit) throw invalidSourceRecord;
  unit = inline || unit || null
  if (invalid.test(line + ' ' + (unit || '')) || (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(0+|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(unit))))
    throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' ')
  const number = words.shift()
  const dir = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const types = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Rdg Ctr'.split(' ')
  const end = words.pop()
  const suffix = types.find(t => t.toUpperCase() === end)
  const pre = dir.test(words[0]) ? words.shift() : null
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !suffix || !words.length ||
      words.some(w => !/^[A-Z0-9.'-]+$/.test(w) || !/[A-Z]/.test(w) || dir.test(w) ||
        /^(APT|UNIT|STE|SUITE|BLDG|LOT|AND|OR|FLOOR|RM)$/.test(w)))
    throw invalidSourceRecord;
  return {street_number:number, street_pre_directional_text:pre, street_name:words.join(' '),
    street_suffix_type:suffix, street_post_directional_text:post, unit_identifier:unit,
    route_number:null, city_name:null, county_name:'Summit', state_code:'OH', country_code:'US',
    postal_code:null, plus_four_postal_code:null}
}

const url = 'https://propertyaccess.summitoh.net/datalets/datalet.aspx'
const query = (pin, mode) => ({mode:[mode], UseSearch:['no'], pin:[pin]})
const jobs = pin => modes.map(mode => ({mode, key:mode, q:query(pin, mode)}))

function table($, name, optional = false) {
  const tables = $('table[id]').toArray().filter(t => $(t).attr('id') === name)
  if (!tables.length && optional) return []
  if (tables.length !== 1) throw Error('Missing or duplicate ' + name)
  return $(tables[0]).find('tr').toArray().map(tr => $(tr).children('th,td').toArray()
    .map(cell => clean($(cell).text()))).filter(row => row.some(Boolean))
}
function fields($, name, optional = false) {
  const rows = table($, name, optional).filter(row => row[0])
  if (new Set(rows.map(r => r[0])).size !== rows.length || rows.some(r => r.length !== 2))
    throw invalidSourceRecord;
  return Object.fromEntries(rows)
}
function identify($, job, pin, profile) {
  const {mode, q} = job
  const year = $('#hdTaxYear').val()
  const header = clean($('h1 td.DataletHeaderBottom[align=right]').text()).toUpperCase()
  const route = clean($('h1 td.DataletHeaderTop[align=right]').text())
  const expected = {hdPin:pin, hdXPin:pin, hdJur:'000', hdXJur:'000', hdMode:mode.toUpperCase(),
    hdXTaxYr:year, hdCard:q.card?.[0] || '1'}
  if (!valid(pin) || !/^20\d\d$/.test(year) || +year > new Date().getUTCFullYear() + 1 ||
      Object.entries(expected).some(([k,v]) => $('input[id="' + k + '"]').length !== 1 || $('#' + k).val() !== v) ||
      clean($('h1 td.DataletHeaderTop[align=left]').text()) !== 'PARID: ' + pin ||
      /system encountered a problem|access denied|verify you are human/i.test($('body').text()))
    throw invalidSourceRecord;
  if (profile) {
    if (profile.header !== header || profile.route !== route || profile.year !== year)
      throw invalidSourceRecord;
    return profile
  }
  const basic = fields($, 'Basic Information')
  const parts = clean(basic['Site Address']).toUpperCase().split(',').map(clean)
  const city = /^([A-Z][A-Z .'-]+) (4[3-5]\d{3})(?:-(\d{4})?)?$/.exec(parts[2])
  if (parts.length !== 3 || !city || invalid.test(city[1]) || parts[0] !== header ||
      !basic['Alternate ID'] || route !== 'ROUTE: ' + basic['Alternate ID'])
    throw invalidSourceRecord;
  const site = {...address(parts[0], parts[1]), city_name:city[1], postal_code:city[2],
    plus_four_postal_code:city[3] || null}
  return {site, year, header, route, basic}
}

function nextPages($, job, queue, pin, year) {
  const {mode, q} = job
  for (const a of $('a.NavArrows[title="next page"]').toArray()) {
    const href = $(a).attr('href')
    const m = /^\.\.\/Datalets\/Datalet\.aspx\?mode=(\w+)&UseSearch=no&pin=(\d+)&jur=000&taxyr=(\d+)&card=(\d+)&item=(\d+)&State=([\d|]+)&items=(\d+)$/i.exec(href)
    if (!m || m[1] !== mode || m[2] !== pin || m[3] !== year) throw invalidSourceRecord;
    const [, , , , card, item, state, items] = m
    if (q.item && q.item[0] !== item) continue
    if (+card !== +(q.card?.[0] || 1) + 1 || +card > 60) throw Error('Invalid detail sequence')
    const key = mode + '_' + item + '_' + card
    if (queue.some(j => j.key === key)) throw Error('Duplicate detail')
    queue.push({mode, key, q:{...query(pin, mode), jur:['000'], taxyr:[year], card:[card],
      item:[item], State:[state], items:[items]}})
  }
}

function amount(s) {
  if (!/^-?\$?(?:\d{1,3}(?:,\d{3})+|\d+|(?=\.))(?:\.\d+)?$/.test(s)) throw Error('Invalid amount ' + s)
  const v = Number(s.replace(/[$,]/g,''))
  if (!Number.isFinite(v)) throw Error('Non-numeric amount')
  return v
}
function yearOf(v) {
  if (!v) return undefined
  if (!/^\d{4}$/.test(v) || +v < 1700 || +v > new Date().getUTCFullYear() + 1)
    throw invalidSourceRecord;
  return +v
}
function writer(input, writeJson, writeRelationship) {
  const link = (type, from, to) => writeRelationship({type, from, to, name:'rel_' + from + '_to_' + to})
  async function emit(type, key, facts, ...refs) {
    await writeJson(key, facts)
    for (const ref of refs) await link(type + '_has_source_http_request', key, 'source_http_request_' + ref)
  }
  async function source(key, name, request, title, original_url) {
    const id = 'source_http_request_' + key
    await writeJson(id, request)
    await link('source_http_request_has_source_document', id, input.capture_documents[name])
    await emit('file', 'file_' + key, {name:title, original_url}, key)
  }
  return {emit, link, source}
}

const modes = ['profileall', 'land_summary', 'oby', 'sales_summary', 'value_history', 'tax_history']

function party(text) {
  if (!text || /\b(?:TR|TRUST|TRUSTEE|ESTATE|HEIRS|ET ?AL|C\/O|REDACTED|SURV|UNKNOWN)\b/.test(text)) return
  if (/\b(?:LLC|INC|LTD|CORP|COMPANY|CO|CORPORATION)\.?$/.test(text) &&
      !/\b(?:LLC|INC|LTD|CORP|CO|COMPANY)\b.+\b(?:AND|&|LLC|LTD|INC|CORP)\b/.test(text))
    return ['company', {name:text, sunbiz_document_number:null}]
  const m = /^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]+))?(?: (II|III|IV))?$/.exec(text)
  if (!m || /\b(?:AND|OR|OF|CITY|STATE|DEPARTMENT|BOARD|COUNTY|FEDERAL|NATIONAL|UNITED|BANK|HOUSING|LIVING|ASSOCIATION|FOUNDATION|LLC|LTD|INC|CO|COMPANY|CORP|II$|III$|JR|SR)\b/.test(text.replace(/ (II|III|IV)$/,''))) return
  const title = s => s && s[0] + s.slice(1).toLowerCase()
  return ['person', {last_name:title(m[1]), first_name:title(m[2]), middle_name:title(m[3]) || null,
    suffix_name:m[4] || null, prefix_name:null, birth_date:null, us_citizenship_status:null, veteran_status:null}]
}
function lot(acres, sqft) {
  return {lot_type:acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
    lot_size_acre:acres, lot_area_sqft:sqft, lot_length_feet:null, lot_width_feet:null, landscaping_features:null,
    view:null, fencing_type:null, fence_height:null, fence_length:null, driveway_material:null,
    driveway_condition:null, lot_condition_issues:null}
}
const emptyStructure = {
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
const emptyLayout = {
  space_type:null,
  flooring_material_type:null,
  size_square_feet:null,
  has_windows:null,
  window_design_type:null,
  window_material_type:null,
  window_treatment_type:null,
  furnished:null,
  paint_condition:null,
  flooring_wear:null,
  clutter_level:null,
  visible_damage:null,
  countertop_material:null,
  cabinet_style:null,
  fixture_finish_quality:null,
  design_style:null,
  natural_light_quality:null,
  decor_elements:null,
  pool_type:null,
  pool_equipment:null,
  spa_type:null,
  safety_features:null,
  view_type:null,
  lighting_features:null,
  condition_issues:null,
  pool_condition:null,
  pool_surface_type:null,
  pool_water_quality:null
}
const emptyUtility = {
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
async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const {link, emit, source} = writer(input, writeJson, writeRelationship)
  const captures = input.captures.captures
  const pin = captures.find(c => c.name === 'profileall')?.request?.multiValueQueryString?.pin?.[0]
  if (!valid(pin) || captures.length < modes.length) throw invalidSourceRecord;
  const pages = {}
  let profile
  const queue = jobs(pin)
  for (const job of queue) {
    const {key, q:expected} = job
    const name = key.replaceAll('_','-')
    const req = captures.find(c => c.name === name)?.request
    const q = req?.multiValueQueryString
    if (req?.url !== url || req.method !== 'GET' || Object.keys(q || {}).length !== Object.keys(expected).length ||
        Object.entries(expected).some(([k,v]) => JSON.stringify(q[k]) !== JSON.stringify(v)))
      throw Error('Summit request mismatch for ' + name)
    const $ = load(await readCapture(name))
    pages[key] = $
    profile = identify($, job, pin, profile)
    nextPages($, job, queue, pin, profile.year)
    await source(key, name, req, 'Summit County Fiscal Office ' + pin + ' ' + key.replaceAll('_',' '),
      url + '?' + Object.entries(expected).map(([k,v]) => k + '=' + encodeURIComponent(v[0])).join('&'))
  }
  if (captures.length !== queue.length) throw invalidSourceRecord;
  const {basic, year, site} = profile
  const single = /^510 - R - SINGLE FAMILY DWELLING\b/.test(basic['Land Use Code'])
  if (single && basic.Class !== 'R - RESIDENTIAL') throw Error('Use class conflict')
  // The later cost ladder repeats Basement as a dollar adjustment.
  const residential = table(pages.profileall, 'Residential', true).filter(r => r[0])
  const cut = residential.findIndex(r => r[0] === 'Cost Ladder')
  const entries = residential.slice(0, cut < 0 ? residential.length : cut)
  if (new Set(entries.map(r => r[0])).size !== entries.length) throw Error('Conflicting residential details')
  const card = Object.fromEntries(entries)
  const costs = cut < 0 ? {} : Object.fromEntries(residential.slice(cut+1))
  if (card['Tax Year'] && card['Tax Year'] !== year) throw invalidSourceRecord;
  const property = {
    parcel_identifier:pin, property_type:single ? 'SingleFamily' : 'LandParcel',
    property_usage_type:({'R - RESIDENTIAL':'Residential','C - COMMERCIAL':'Commercial',
      'I - INDUSTRIAL':'Industrial','A - AGRICULTURAL':'Agricultural'})[basic.Class],
    number_of_units:single ? 1 : undefined, number_of_units_type:single ? 'One' : undefined,
    property_legal_description_text:clean([1,2,3].map(i => basic['Description ' + i]).join(' ')) || null
  }
  if (basic['# of Cards'] === '1' && card.Card === '1') {
    property.property_structure_built_year = yearOf(card['Year Built'])
    property.property_effective_built_year = yearOf(card['Effective Year'])
    if (card['Square Feet']) property.livable_floor_area = String(amount(card['Square Feet']))
  }
  await emit('property', 'property', property, 'profileall')
  await emit('normalized_address','normalized_address',site,'profileall')
  await link('property_has_address','property','normalized_address')
  await emit('location','location',{township:null, range:null, section:null, block:null},'profileall')
  await link('property_has_location','property','location')
  for (const key of Object.keys(pages)) await link('property_has_file','property','file_' + key)

  if (basic['# of Cards'] !== '1') throw Error('Multiple property cards require review')
  await emit('parcel','parcel',{parcel_identifier:pin},'profileall')
  await link('property_has_parcel','property','parcel')
  const [ownerHeading, ...owners] = table(pages.profileall,'Owner(s)')
  if (ownerHeading.join('|') !== 'Owner 1|Owner 2') throw Error('Unknown owner columns')
  for (const [i, names] of owners.entries()) {
    const owner = !names[1] && party(names[0])
    if (!owner) continue
    const key = owner[0] + '_owner_' + i
    await emit(owner[0],key,owner[1],'profileall')
    await link(owner[0] + '_has_property',key,'property')
  }
  const [heading,...lines] = table(pages.profileall,'Land Summary')
  const land = queue.filter(job => job.mode === 'land_summary')
  if (!lines.length || lines.length !== land.length ||
      heading.join('|') !== 'Line #|Land Type|Square Feet|Acres|Market Land Value')
    throw Error('Incomplete land table')
  let sqft = 0, acres = 0
  for (const [i,row] of lines.entries()) {
    const $ = pages[land[i].key]
    const part = fields($,'Land')
    if (part['Tax Year'] !== year || row.length !== 5 ||
        JSON.stringify(table($,'Land Summary')) !== JSON.stringify([heading,...lines]) ||
        ['Line #','Land Type','Square Feet','Acres'].some((k,j) => row[j] !== part[k]) ||
        amount(row[4]) !== amount(part.Value)) throw invalidSourceRecord;
    sqft += amount(row[2])
    acres += amount(row[3])
  }
  if (acres <= 0 || sqft <= 0 || Math.abs(acres*43560-sqft) > 4*lines.length)
    throw Error('Inconsistent assessment lot areas')
  const siteLot = lot(+acres.toFixed(6), sqft)
  const refs = ['profileall', ...land.map(job => job.key)]
  if (lines.length === 1) {
    const line = fields(pages.land_summary,'Land')
    if (line['Actual Footage']) siteLot.lot_width_feet = amount(line['Actual Footage'])
    if (line['Actual Depth']) siteLot.lot_length_feet = amount(line['Actual Depth'])
  }
  for (const {key} of queue.filter(job => job.mode === 'oby')) {
    const data = fields(pages[key],'Outbuildings',true)
    if (!data.Description && /--\s*No Data\s*--/i.test(pages[key]('body').text())) continue
    if (data['Tax Year'] !== year || !data.Description) throw invalidSourceRecord;
    if (data.Description === 'FENCE CHAIN LINK') {
      siteLot.fencing_type = 'ChainLink'
      refs.push(key)
    }
    if (['PAVING ASPHALT','PAVING ASPH/BLACK TOP','PAVING CONCRETE'].includes(data.Description)) {
      siteLot.paving_type = data.Description.endsWith('CONCRETE') ? 'Concrete' : 'Asphalt'
      siteLot.paving_area_sqft = (siteLot.paving_area_sqft || 0) + amount(data.Area)
      refs.push(key)
    }
  }
  await emit('lot','lot',siteLot,...refs)
  await link('property_has_lot','property','lot')
  if (card.Card) {
    if (card.Card !== '1' || card['Tax Year'] !== year) throw invalidSourceRecord;
    const structure = {...emptyStructure, number_of_stories:amount(card.Stories),
      architectural_style_type:({'34 - RANCH':'Ranch','33 - COLONIAL':'Colonial'})[card.Style] || null,
      exterior_wall_material_primary:({'2 - BRICK':'Brick'})[card['Exterior Wall']] || null,
      foundation_type:({'1 - FULL':'Full Basement','2 - PART':'Partial Basement'})[card.Basement] || null,
      finished_basement_area:card['Finished Basement'] ? amount(card['Finished Basement']) : undefined}
    await emit('structure','structure',structure,'profileall')
    await link('property_has_structure','property','structure')
    const utility = {...emptyUtility,
      heating_system_type:card.Heat === '2 - CENTRAL' ? 'Central' :
        card['Heating Fuel Type'] === '2 - GAS' ? 'Gas' : null,
      cooling_system_type:card.Heat === '3 - CENTRAL AIR CONDITION' ? 'CentralAir' : null,
      plumbing_fixture_count:card['Total Fixtures'] ? amount(card['Total Fixtures']) : undefined}
    await emit('utility','utility',utility,'profileall')
    await link('property_has_utility','property','utility')
    async function space(key, type, index, extra = {}) {
      await emit('layout',key,{...emptyLayout, space_type:type, space_type_index:index,
        is_finished:true, is_exterior:false, building_number:1, ...extra},'profileall')
      await link('property_has_layout','property',key)
      if (key !== 'layout') await link('layout_has_layout','layout',key)
    }
    await space('layout','Building','1',{built_year:property.property_structure_built_year,
      livable_area_sq_ft:amount(card['Square Feet'])})
    await link('layout_has_structure','layout','structure')
    await link('layout_has_utility','layout','utility')
    let index = 0
    const room = (name, extra) => space('layout_room_' + (++index),name,'1.' + index,extra)
    for (const [label,type] of Object.entries({Bedrooms:'Bedroom','Full Baths':'Full Bathroom',
        'Half Baths':'Half Bathroom / Powder Room','Family Rooms':'Family Room'})) {
      const count = card[label] ? amount(card[label]) : 0
      if (!Number.isInteger(count) || count < 0 || count > 100) throw Error('Impossible ' + label)
      for (let i = 0; i < count; i++) await room(type)
    }
    if (card.GFLA) await room('First Floor',{livable_area_sq_ft:amount(card.GFLA)})
    if (/FULL FINISHED$/.test(card.Attic)) await room('Attic')
  }

  const [columns, ...sales] = table(pages.sales_summary, 'Sales Summary')
  const details = queue.filter(job => job.mode === 'sales_summary')
  const summary = table(pages.profileall, 'Sales Summary')
  if (!sales.length || sales.length !== details.length ||
      columns.join('|') !== 'Date|Price|Trans #|Seller|Buyer|Validity Code|# of Parcels' ||
      JSON.stringify(summary) !== JSON.stringify([columns, ...sales]))
    throw invalidSourceRecord;
  const seen = new Set()
  let previous, transfers = 0
  for (const [i,row] of sales.entries()) {
    const page = details[i].key
    const detail = fields(pages[page], 'Sales Details')
    const id = detail['Sales Key #']
    if (!/^\d+$/.test(id) || seen.has(id) || row.length !== 7 ||
        JSON.stringify(table(pages[page], 'Sales Summary')) !== JSON.stringify(summary) ||
        ['Sale Date','Sale Price','Deed Transfer #','Seller','Buyer','Validity Code','# of Parcels']
          .some((k,j) => detail[k] !== row[j]))
      throw invalidSourceRecord;
    seen.add(id)
    const [m,d,y] = row[0].split('-')
    const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(m) + 1
    const day = y + '-' + String(month).padStart(2,'0') + '-' + d
    if (!/^[A-Z]{3}-\d\d-\d{4}$/.test(row[0]) || !month || +y < 1800 ||
        new Date(Date.UTC(+y,month-1,+d)).toISOString().slice(0,10) !== day ||
        ['1899-12-30','1900-01-01','1970-01-01'].includes(day) || Date.parse(day) > Date.now() ||
        (previous && previous < day)) throw invalidSourceRecord;
    previous = day
    // An easement can be listed with sales even though title did not transfer.
    if (/\b(?:EASEMENT|MORTGAGE|RELEASE OF LIEN)\b/i.test(detail['Instrument Type'])) continue
    if (!detail['Instrument Type'] || (detail['Instrument Type'] !== '-' &&
        !/\bDEED\b/i.test(detail['Instrument Type']))) throw invalidSourceRecord;
    transfers++
    const price = row[1] ? amount(row[1]) : null
    if (price < 0 || (row[6] && !/^\d+$/.test(row[6]))) throw invalidSourceRecord;
    const allocated = row[6] === '1' && !/multi|multiple|assemblage|package/i.test([row[5],detail['Sale Type'],detail['Note 1'],detail['Note 2']].join(' '))
    const key = 'sales_history_' + (i+1)
    await emit('sales_history', key, {ownership_transfer_date:day,
      purchase_price_amount:allocated && price > 0 ? price : undefined}, ...new Set(['profileall','sales_summary',page]))

    await link('property_has_sales_history','property',key)
    const buyer = party(detail.Buyer)
    if (buyer) {
      const who = buyer[0] + '_buyer_' + (i+1)
      await emit(buyer[0],who,buyer[1],page)
      await link('sales_history_has_' + buyer[0],key,who)
    }
    // A local conveyance number is not the recorder's instrument number.
    const deed = {}
    const ref = /^(\d+)\s*\/\s*(\d+)$/.exec(detail['Book / Page'])
    if (ref) {
      deed.book = ref[1]
      deed.page = ref[2]
    }
    const type = detail['Instrument Type']?.replaceAll('’',"'")
    if (type === "SD - Sheriff's Deed") deed.deed_type = "Sheriff's Deed"
    if (Object.keys(deed).length) {
      await emit('deed','deed_' + (i+1),deed,page)
      await link('sales_history_has_deed',key,'deed_' + (i+1))
    }
  }

  const app = fields(pages.profileall, 'Appraised Value (100%)')
  const assessed = fields(pages.profileall, 'Assessed Value (35%)')
  if (app.Year !== year || amount(assessed['Assessed Land']) + amount(assessed['Assessed Building']) !==
      amount(assessed['Assessed Total'])) throw invalidSourceRecord;
  const [head, ...values] = table(pages.value_history,'Value History')
  const [labels, ...ledger] = table(pages.tax_history,'Tax History')
  if (head.join('|') !== 'Year|Land|Building|Total|CAUV' || values[0]?.[0] !== year ||
      labels.join('|') !== 'Year|Date|Settle|Project|Action/Code|1st Half|2nd Half')
    throw invalidSourceRecord;
  // Reconcile both half-year totals before removing special assessments,
  // penalties and interest. Never annualize an incomplete ledger.
  const charges = new Map(), homestead = new Map(), totals = new Set()
  let current, halves, net, credit
  const validYear = y => /^\d{4}$/.test(y) && +y >= 1800 && y <= year
  const cents = s => s ? Math.round(amount(s) * 100) : 0
  for (const row of ledger) {
    if (row.length !== 7) throw invalidSourceRecord;
    if (row[0]) {
      if (!validYear(row[0]) || (current && (current <= row[0] || !totals.has(current))))
        throw invalidSourceRecord;
      current = row[0]
      halves = [0,0]
      net = credit = 0
      continue
    }
    if (!current) throw Error('Missing ledger year')
    const code = row[4]
    if (code === 'Payments:' || code === 'Amount Due:' || code.startsWith('PAY/')) continue
    if (totals.has(current)) throw Error('Unexpected entry after yearly charges')
    const values = row.slice(5).map(cents)
    if (code === 'Charges:') {
      if (values.some((v,i) => v !== halves[i])) throw Error('Unbalanced tax history ' + current)
      totals.add(current)
      if (row[5] && row[6]) {
        charges.set(current, net / 100)
        if (credit < 0) homestead.set(current, -credit / 100)
      }
      continue
    }
    if (!/^(?:DUP|ADJ)\/(?:SAC|SAF|SAP|PEN|INT|ADJ|HRB|RLB|HOM|ICC)$/.test(code))
      throw Error('Unknown charge code ' + code)
    halves[0] += values[0]
    halves[1] += values[1]
    if (/\/(SAC|SAF|SAP|PEN|INT)$/.test(code) || row[3]) continue
    net += values[0] + values[1]
    if (code.endsWith('/HOM')) credit += values[0] + values[1]
  }
  if (!totals.has(current)) throw Error('Missing tax charges')
  const years = new Map()
  for (const row of values) {
    const [y, land, building, total, cauv] = row
    if (row.length !== 5 || !validYear(y) || years.has(y) || amount(land) < 0 || amount(building) < 0 ||
        amount(land) + amount(building) !== amount(total)) throw invalidSourceRecord;
    if (y === year && ['Appraised Land','Appraised Building','Appraised Total']
        .some((k,j) => amount(app[k]) !== amount(row[j+1]))) throw invalidSourceRecord;
    years.set(y,{property_land_amount:amount(land), property_building_amount:amount(building),
      property_market_value_amount:amount(total), agricultural_valuation_amount:cauv ? amount(cauv) : undefined})
  }
  for (const y of new Set([...years.keys(), ...charges.keys()])) {
    const key = 'tax_' + y
    const refs = []
    if (years.has(y)) refs.push('value_history')
    if (charges.has(y)) refs.push('tax_history')
    if (y === year) refs.push('profileall')
    await emit('tax', key, {tax_year:+y, property_building_amount:null, ...years.get(y),
      property_assessed_value_amount:y === year ? amount(assessed['Assessed Total']) : undefined,
      building_replacement_cost_amount:y === year && costs['Dwelling RCN'] && costs['Additions RCN'] && basic['# of Cards'] === '1'
        ? amount(costs['Dwelling RCN']) + amount(costs['Additions RCN']) : undefined,
      building_depreciated_value_amount:y === year && costs['Total RCNLD'] && basic['# of Cards'] === '1'
        ? amount(costs['Total RCNLD']) : undefined,
      yearly_tax_amount:charges.get(y), monthly_tax_amount:null, period_start_date:null, period_end_date:null}, ...refs)
    await link('property_has_tax','property',key)

    if (y === year && basic['Taxing District']) {
      await emit('tax_jurisdiction','tax_jurisdiction',{jurisdiction_name:basic['Taxing District'],
        jurisdiction_type:null},'profileall')
      await link('tax_has_tax_jurisdiction',key,'tax_jurisdiction')
    }
    const currentHomestead = y === year &&
      fields(pages.profileall,'Homestead, OOC, Rental Reg')['Homestead Exemption'] === 'YES'
    if (homestead.has(y) || currentHomestead) {
      await emit('tax_exemption','tax_exemption_' + y,{tax_year:+y, exemption_type:'Homestead',
        exemption_value:homestead.get(y)},homestead.has(y) ? 'tax_history' : 'profileall')
      if (y === year && basic['Taxing District'])
        await link('tax_jurisdiction_has_tax_exemption','tax_jurisdiction','tax_exemption_' + y)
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
