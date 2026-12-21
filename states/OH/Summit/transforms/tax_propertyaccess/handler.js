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

const modes = ['profileall', 'value_history', 'tax_history']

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

    if (homestead.has(y)) {
      await emit('tax_exemption','tax_exemption_' + y,{tax_year:+y,
        exemption_type:'Homestead', exemption_value:homestead.get(y)},'tax_history')
      if (y === year) await link('tax_has_exemptions',key,'tax_exemption_' + y)
    }
    for (const ref of refs) await link('tax_has_file',key,'file_' + ref)
  }
  const district = /^(\d+) - (.+)$/.exec(basic['Taxing District'])
  if (district) {
    await emit('tax_authority','tax_authority',{authority_name:district[2],
      authority_account_identifier:district[1], authority_category:null},'profileall')
    await link('property_has_tax_authority','property','tax_authority')
    await link('tax_has_authority','tax_' + year,'tax_authority')
  }
  if (!homestead.has(year) && fields(pages.profileall,'Homestead, OOC, Rental Reg')['Homestead Exemption'] === 'YES') {
    await emit('tax_exemption','tax_exemption',{tax_year:+year, exemption_type:'Homestead'},'profileall')
    await link('tax_has_exemptions','tax_' + year,'tax_exemption')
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
  const other = new Set(["land-summary","land-summary-#-#","oby","oby-#-#","sales-summary","sales-summary-#-#"])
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
