const clean = s => String(s ?? '').trim().replace(/\s+/g, ' ')
function address(street, locality) {
  const line = clean(street).toUpperCase()
  const city = /^([A-Z][A-Z .'-]*) OH (\d{5})(?:[- ](\d{4}))?$/.exec(clean(locality).toUpperCase())
  const match = /^([1-9]\d*[A-Z]?) ([A-Z0-9 .'-]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!city || !/^4[3-5]\d{3}$/.test(city[2]) || !match ||
      /\b(?:NO ADDRESS|NO NAME|NO SITUS|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|NOT AVAILABLE|TBD|UNKNOWN|UNK|NONE|UNNAMED|UNDETERMINED|PENDING|NULL|NA|VACANT|MULTIPLE|VARIOUS|TEST|ADDRESS|PO BOX|SITUS)\b/.test(line + ' ' + city[1]) ||
      (match[3] && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(match[3]) || /^0+$/.test(match[3]))))
    throw Error('Missing or invalid Lucas property address')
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
    throw Error('Ambiguous street or unit')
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
    throw Error('Invalid Lucas ' + mode + ' header')
  if (mode !== 'summary') {
    if (profile.street !== street || profile.assessor !== assessor) throw Error('Parcel or street conflict on ' + mode)
    return profile
  }
  const summary = table($, 'Summary - General')
  const data = fields($, 'Summary - General')
  const i = summary.findIndex(row => row[0] === 'Property Address')
  if (i < 0 || data['Property Address'] !== street || summary[i+1]?.[0] !== '' ||
      summary[i+2]?.[0] !== 'Mailing Address') throw Error('Conflicting or incomplete Lucas property address')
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
async function acquireParcel({input, params, tools}) {
  const pin = input?.parcel_id
  if (Object.keys(params || {}).length || Object.keys(input || {}).join() !== 'parcel_id' ||
      typeof pin !== 'string' || !/^\d{7}$/.test(pin)) throw Error('Expected only parcel_id')
  const year = String(new Date().getUTCFullYear())
  let profile
  for (const mode of modes) {
    let extra = {}
    for (let card = 1; extra; card++) {
      if (profile) await new Promise(resolve => setTimeout(resolve, 1600))
      const reply = await tools.http.request({url, method:'GET', multiValueQueryString:{...query(pin, year, mode), ...extra}})
      if (reply.status !== 200) throw Error('Auditor HTTP ' + reply.status)
      const $ = tools.cheerio.load(reply.text())
      profile = identify($, pin, year, mode, profile, card)
      await tools.capture.save(mode.replaceAll('_','-') + (card > 1 ? '-' + card : ''), reply)
      extra = nextCard($, pin, year, mode, card)
    }
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
