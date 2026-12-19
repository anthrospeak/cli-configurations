import { load } from 'cheerio'
const valid = id => typeof id === 'string' && /^[0-9]{7}$/.test(id) && !/^0+$/.test(id)
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const invalid = /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|NONE|NULL|NO NAME|NO ADDRESS|NO SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TBA|TEST|N\/?A|PO BOX|ADDRESS|UNAVAILABLE|UNDEFINED|REDACTED|UNDETERMINED)\b/
function address(line, unit) {
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && inline !== unit) throw Error('Conflicting units')
  unit = inline || unit || null
  if (invalid.test(line + ' ' + (unit || '')) || (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(0+|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(unit))))
    throw Error('Invalid site or unit')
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
    throw Error('Ambiguous Summit property street')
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
    throw Error('Conflicting ' + name + ' fields')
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
    throw Error('Invalid Summit parcel on ' + mode)
  if (profile) {
    if (profile.header !== header || profile.route !== route || profile.year !== year)
      throw Error('Conflicting Summit record headers')
    return profile
  }
  const basic = fields($, 'Basic Information')
  const parts = clean(basic['Site Address']).toUpperCase().split(',').map(clean)
  const city = /^([A-Z][A-Z .'-]+) (4[3-5]\d{3})(?:-(\d{4})?)?$/.exec(parts[2])
  if (parts.length !== 3 || !city || invalid.test(city[1]) || parts[0] !== header ||
      !basic['Alternate ID'] || route !== 'ROUTE: ' + basic['Alternate ID'])
    throw Error('Incomplete or conflicting Summit situs')
  const site = {...address(parts[0], parts[1]), city_name:city[1], postal_code:city[2],
    plus_four_postal_code:city[3] || null}
  return {site, year, header, route, basic}
}

function nextPages($, job, queue, pin, year) {
  const {mode, q} = job
  for (const a of $('a.NavArrows[title="next page"]').toArray()) {
    const href = $(a).attr('href')
    const m = /^\.\.\/Datalets\/Datalet\.aspx\?mode=(\w+)&UseSearch=no&pin=(\d+)&jur=000&taxyr=(\d+)&card=(\d+)&item=(\d+)&State=([\d|]+)&items=(\d+)$/i.exec(href)
    if (!m || m[1] !== mode || m[2] !== pin || m[3] !== year) throw Error('Unexpected detail link')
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
    throw Error('Invalid building year')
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

const modes = ['profileall', 'sales_summary']

export async function handler({input, readCapture, writeJson, writeRelationship}) {
  const {link, emit, source} = writer(input, writeJson, writeRelationship)
  const captures = input.captures.captures
  const pin = captures.find(c => c.name === 'profileall')?.request?.multiValueQueryString?.pin?.[0]
  if (!valid(pin) || captures.length < modes.length) throw Error('Incomplete Fiscal Office evidence')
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
  if (captures.length !== queue.length) throw Error('Unexpected extra pages')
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
  if (card['Tax Year'] && card['Tax Year'] !== year) throw Error('Wrong residential card')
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

  const [columns, ...sales] = table(pages.sales_summary, 'Sales Summary')
  const details = queue.filter(job => job.mode === 'sales_summary')
  const summary = table(pages.profileall, 'Sales Summary')
  if (!sales.length || sales.length !== details.length ||
      columns.join('|') !== 'Date|Price|Trans #|Seller|Buyer|Validity Code|# of Parcels' ||
      JSON.stringify(summary) !== JSON.stringify([columns, ...sales]))
    throw Error('Incomplete or conflicting transfers')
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
      throw Error('Conflicting transfer detail ' + (i+1))
    seen.add(id)
    const [m,d,y] = row[0].split('-')
    const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(m) + 1
    const day = y + '-' + String(month).padStart(2,'0') + '-' + d
    if (!/^[A-Z]{3}-\d\d-\d{4}$/.test(row[0]) || !month || +y < 1800 ||
        new Date(Date.UTC(+y,month-1,+d)).toISOString().slice(0,10) !== day ||
        ['1899-12-30','1900-01-01','1970-01-01'].includes(day) || Date.parse(day) > Date.now() ||
        (previous && previous < day)) throw Error('Invalid transfer chronology')
    previous = day
    // An easement can be listed with sales even though title did not transfer.
    if (/\b(?:EASEMENT|MORTGAGE|RELEASE OF LIEN)\b/i.test(detail['Instrument Type'])) continue
    if (!detail['Instrument Type'] || (detail['Instrument Type'] !== '-' &&
        !/\bDEED\b/i.test(detail['Instrument Type']))) throw Error('Unclassified transfer instrument')
    transfers++
    const price = row[1] ? amount(row[1]) : null
    if (price < 0 || (row[6] && !/^\d+$/.test(row[6]))) throw Error('Invalid consideration or parcel count')
    const allocated = row[6] === '1' && !/multi|multiple|assemblage|package/i.test([row[5],detail['Sale Type'],detail['Note 1'],detail['Note 2']].join(' '))
    const key = 'sales_history_' + (i+1)
    await emit('sales_history', key, {ownership_transfer_date:day,
      purchase_price_amount:allocated && price > 0 ? price : undefined}, ...new Set(['profileall','sales_summary',page]))

    // The standalone group permits only one primary transfer and one direct file link.
    if (transfers === 1) {
      await link('property_has_sales_history','property',key)
      await link('sales_history_has_file',key,'file_' + page)
    }
  }
  if (!transfers) throw Error('No ownership transfers')
}
