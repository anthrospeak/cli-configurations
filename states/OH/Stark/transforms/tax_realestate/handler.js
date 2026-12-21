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
const modes = ["profileall", "valuesall", "values_history", "tax_summary"]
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
  await emit('property', 'property', property, ...propertySources)
  await emit('normalized_address', 'normalized_address', site, 'profileall')
  await link('property_has_address', 'property', 'normalized_address')
  for (const mode of Object.keys(pages)) await link('property_has_file', 'property', 'file_' + mode)
  await emit('location', 'location', {township: null, range: null, section: null, block: null}, 'profileall')
  await link('property_has_location', 'property', 'location')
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
    await link('tax_has_file', key, 'file_values_history')
  }
  if (parcel['District Name']) {
    await emit('tax_authority', 'tax_authority', {authority_name: parcel['District Name'],
      authority_account_identifier: parcel['Taxing District'] || null, authority_category: null}, 'profileall')
    await link('property_has_tax_authority', 'property', 'tax_authority')
    await link('tax_has_authority', 'tax_' + year, 'tax_authority')
  }
  const credits = fields(pages.profileall, 'Credits & Programs')
  for (const [label, exemption_type] of [['Homestead Exemption','Homestead'],['Disabled Veteran Benefit','Wid/Vet/Dis']]) {
    if (credits[label] !== 'YES') continue
    const key = 'tax_exemption_' + label.split(' ')[0]
    await emit('tax_exemption', key, {tax_year: +year, exemption_type}, 'profileall')
    await link('tax_has_exemptions', 'tax_' + year, key)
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
  const other = new Set(["commercial","commercial-#-#","land","land-#-#","oby","residential","sales","sales-#-#"])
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
