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
const modes = ['summary', 'transfers']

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
  await emit('property', 'property', property, ...refs)
  await emit('normalized_address', 'normalized_address', site, 'summary')
  await link('property_has_address', 'property', 'normalized_address')
  for (const file of files) await link('property_has_file', 'property', file)
  const lotNumber = /\bLOT (\d+[A-Z]?(?: \d+\/\d+)?)\b/.exec(legal)?.[1]
  await emit('location', 'location', {township:null, range:null, section:null, block:null,
    lot: lotNumber && !/\bLOTS\b|\bLOT .*\bLOT |\bLOT \d+ (?:TO|AND|&)/.test(legal) ? lotNumber : null}, 'summary')
  await link('property_has_location', 'property', 'location')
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
    if (!i) await link('property_has_sales_history', 'property', sale)
    if (!i) await link('sales_history_has_file', sale, 'file_' + key)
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
  const other = new Set(["attributes","attributes-buildinginfo#","commercial","currenttaxes","land","priortaxes","values"])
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
