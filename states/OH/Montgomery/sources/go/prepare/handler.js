const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim()
const pinPattern = /^[A-Z]\d{2} \d{5} \d{4}$/
const invalid = /\b(?:UNKNOWN|UNK|UNNAMED|NO NAME|NONAME|NONE|NULL|ADDRESS|SITUS|UNAVAILABLE|NOT ASSIGNED|UNASSIGNED|VACANT|UNDETERMINED|VARIOUS|MULTIPLE|TBD|EXEMPT|WITHHELD|REDACTED|NO SITE|N\/?A|TEST|P O BOX|PO BOX|PENDING)\b/
const directions = /^(?:N|E|S|W|NE|NW|SE|SW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')
function address(value) {
  const line = clean(value).toUpperCase()
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!m || invalid.test(line) || /^0+$|^-|-$/.test(m[3] || '') || /^9{5,}$/.test(m[1]))
    throw Error('Missing or placeholder property address')
  const words = m[2].split(' ')
  const post = directions.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unknown street suffix or unit')
  words.pop()
  const pre = directions.test(words[0]) ? words.shift() : null
  if (!words.length || words.some(s => directions.test(s) || !/[A-Z]/.test(s) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s))) throw Error('Ambiguous street')
  return {
    street_number: m[1], street_name: words.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: null, city_name: null,
    postal_code: null, plus_four_postal_code: null,
    county_name: 'Montgomery', state_code: 'OH', country_code: 'US'
  }
}
function rows($, table) {
  if (table.length !== 1) throw Error('Missing or duplicate record table')
  return table.children('tbody,thead,tfoot').children('tr').toArray().map(tr =>
    $(tr).children('td,th').toArray().map(td => clean($(td).text()))
  ).filter(r => r.some(Boolean))
}
function fields(data) {
  const pairs = data.filter(r => r[0])
  if (pairs.some(r => r.length !== 2) || new Set(pairs.map(r => r[0])).size !== pairs.length)
    throw Error('Inconsistent record fields')
  return Object.fromEntries(pairs)
}
const base = 'https://go.mcohio.org/applications/treasurer/search/'
function table($, name) {
  const caption = $('caption').filter((i,e)=>clean($(e).text()).startsWith(name))
  return rows($,caption.parent('table'))
}
function identify($, name, pin, year, summary) {
  if (!pinPattern.test(pin) || !/^20\d{2}$/.test(year)) throw Error('Invalid parcel query')
  if (name === 'saleshist') {
    // The separate history does not repeat the parcel number. Require both
    // the keyed link on this parcel and agreement with its most recent sale.
    const [header,latest,...rest] = table($,'Property sales history')
    if (header?.join('|') !== 'Sales date|Sales price' || !latest || latest[0] !== summary.date ||
        latest[1] !== summary.price || [latest,...rest].some(r=>r.length !== 2 || !r[0]))
      throw Error('Missing or conflicting linked transfer history')
    return summary
  }
  const selection = $('section[aria-labelledby=selected-parcel-heading]')
  if (clean(selection.find('td[width="30%"]').first().text()) !== 'Current Parcel ID: ' + pin ||
      selection.find('input[name=parid]').val() !== pin || $('#selected-taxyear option[selected]').val() !== year)
    throw Error('Conflicting Treasurer parcel or year')
  if (name !== 'master') return summary
  const parcel = fields(table($,'Parcel details'))
  const site = address(parcel.Address)
  if (clean($('h2.section-heading').text()) !== 'Parcel summary for tax year ' + year)
    throw Error('Conflicting summary')
  if (!modes.includes('saleshist')) return {site}
  const link = $('caption a[href^="saleshist.cfm"]')
  if (link.length !== 1 || link.attr('href') !== 'saleshist.cfm?parid=' + encodeURIComponent(pin) + '&taxyr=' + year + '&own1=')
    throw Error('Unexpected sales link')
  const sale = fields(table($,'Most recent sale').slice(1))
  if (!sale.Date || !sale.Price) throw Error('Missing sale summary')
  return {site,date:sale.Date,price:sale.Price}
}
const modes = ["master", "cama", "saleshist"]
async function acquireParcel({input, params, tools}) {
  const pin = input?.parcel_id
  if (typeof pin !== 'string' || !pinPattern.test(pin) || Object.keys(input).join() !== 'parcel_id' ||
      Object.keys(params || {}).length) throw Error('Expected only parcel_id')
  const year = String(new Date().getUTCFullYear())
  let summary
  for (const name of modes) {
    if (summary) await new Promise(resolve => setTimeout(resolve,1800))
    const res = await tools.http.request({
      url:base + name + '.cfm',method:'GET',multiValueQueryString:{parid:[pin],taxyr:[year],own1:['']}
    })
    if (res.status !== 200) throw Error('Treasurer HTTP ' + res.status)
    summary = identify(tools.cheerio.load(res.text()),name,pin,year,summary)
    await tools.capture.save(name,res)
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
