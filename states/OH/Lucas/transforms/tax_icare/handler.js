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
function identify($, pin, year, mode, profile) {
  const header = selector => $('h1 td.' + selector).toArray().map(td => clean($(td).text()))
  const [roll, street, status] = header('DataletHeaderBottom[align=right]')
  const assessor = clean($('h1 td.DataletHeaderTop[align=right]').text())
  if (!/^\d{7}$/.test(pin) || !/^20\d\d$/.test(year) ||
      ['hdPin','hdXPin'].some(k => $('#' + k).val() !== pin) ||
      $('#hdMode').val() !== mode.toUpperCase() || $('#hdTaxYear').val() !== year ||
      $('#hdJur').val() !== '048' || $('#hdXJur').val() !== '048' || $('#hdCard').val() !== '1' ||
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
const modes = ['summary', 'values', 'currenttaxes', 'priortaxes']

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
    const name = mode, key = mode
    const request = captures.find(c => c.name === name)?.request
    const q = request?.multiValueQueryString
    pin ??= q?.pin?.[0]
    year ??= q?.taxyr?.[0]
    const expected = query(pin, year, mode)
    if (request?.method !== 'GET' || request.url !== url || !q ||
        Object.keys(q).length !== Object.keys(expected).length ||
        Object.entries(expected).some(([k,v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
      throw Error('Missing or conflicting request for ' + name)
    const $ = load(await readCapture(name))
    profile = identify($, pin, year, mode, profile)
    pages[mode] = [{$, key}]
    if ($('a.NavArrows[title="next page"]').length) throw Error('Incomplete tax ledger')
    await writeJson(source(key), request)
    await link('source_http_request_has_source_document', source(key), input.capture_documents[name])
    const file = 'file_' + key
    await emit('file', file, {
      name:'Lucas County Auditor ' + pin + ' ' + key.replaceAll('_',' '),
      original_url:url + '?' + Object.entries(q).map(([k,v]) => k + '=' + encodeURIComponent(v[0])).join('&')
    }, key)
    files.push(file)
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
  await emit('property', 'property', property, ...refs)
  await emit('normalized_address', 'normalized_address', site, 'summary')
  await link('property_has_address', 'property', 'normalized_address')
  for (const file of files) await link('property_has_file', 'property', file)
  const lotNumber = /\bLOT (\d+[A-Z]?(?: \d+\/\d+)?)\b/.exec(legal)?.[1]
  await emit('location', 'location', {township:null, range:null, section:null, block:null,
    lot: lotNumber && !/\bLOTS\b|\bLOT .*\bLOT |\bLOT \d+ (?:TO|AND|&)/.test(legal) ? lotNumber : null}, 'summary')
  await link('property_has_location', 'property', 'location')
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
    for (const ref of sources) await link('tax_has_file', key, 'file_' + ref)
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["attributes","attributes-buildinginfo#","commercial","land","transfers","transfers-#"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
