const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const pinPattern = /^[A-Z]\d{2} \d{5} \d{4}$/
const invalid =
  /\b(?:UNKNOWN|UNK|UNNAMED|NO NAME|NONAME|NONE|NULL|ADDRESS|SITUS|UNAVAILABLE|NOT ASSIGNED|UNASSIGNED|VACANT|UNDETERMINED|VARIOUS|MULTIPLE|TBD|EXEMPT|WITHHELD|REDACTED|NO SITE|N\/?A|TEST|P O BOX|PO BOX|PENDING)\b/
const directions = /^(?:N|E|S|W|NE|NW|SE|SW)$/
const suffixes =
  'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(
    ' ',
  )
function address(value) {
  const line = clean(value).toUpperCase()
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(
    line,
  )
  if (!m || invalid.test(line) || /^0+$|^-|-$/.test(m[3] || '') || /^9{5,}$/.test(m[1]))
    throw Error('Missing or placeholder property address')
  const words = m[2].split(' ')
  const post = directions.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.find((s) => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unknown street suffix or unit')
  words.pop()
  const pre = directions.test(words[0]) ? words.shift() : null
  if (
    !words.length ||
    words.some(
      (s) =>
        directions.test(s) || !/[A-Z]/.test(s) || /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s),
    )
  )
    throw Error('Ambiguous street')
  return {
    street_number: m[1],
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Montgomery',
    state_code: 'OH',
    country_code: 'US',
  }
}
const url = 'https://www.mcrealestate.org/datalets/datalet.aspx'
function query(mode, pin, year) {
  return { mode: [mode], UseSearch: ['no'], pin: [pin], jur: ['000'], taxyr: [year] }
}
// Follow only the same parcel's numbered card links. State here is the
// public iasWorld card position (digits and separators), not a session.
function nextCard($, mode, pin, year, card) {
  const next = $('a.NavArrows[title="next page"]')
  if (!next.length) return null
  const href = next.attr('href')
  const prefix =
    '../Datalets/Datalet.aspx?mode=' +
    mode +
    '&UseSearch=no&pin=' +
    encodeURIComponent(pin) +
    '&jur=000&taxyr=' +
    year +
    '&card=' +
    (card + 1)
  const rest =
    href?.startsWith(prefix) &&
    /^&item=(\d+)&State=([0-9|]+)&items=(\d+)$/.exec(href.slice(prefix.length))
  if (next.length !== 1 || !['sales', 'land'].includes(mode) || !rest)
    throw Error('Unexpected Auditor pagination')
  return {
    ...query(mode, pin, year),
    card: [String(card + 1)],
    item: [rest[1]],
    State: [rest[2]],
    items: [rest[3]],
  }
}
function identify($, mode, pin, year, street, card) {
  const line = clean($('td.DataletHeaderBottom[align=left]').text())
  if (
    !pinPattern.test(pin) ||
    !/^20\d{2}$/.test(year) ||
    clean($('td.DataletHeaderTop[align=left]').text()) !== 'PARID: ' + pin ||
    $('#hdPin').val() !== pin ||
    $('#hdXPin').val() !== pin ||
    $('#hdCard').val() !== String(card) ||
    $('#hdMode').val() !== mode.toUpperCase() ||
    $('#hdJur').val() !== '000' ||
    $('#hdTaxYear').val() !== year ||
    $('#hdXTaxYr').val() !== year ||
    !line.startsWith('PARCEL LOCATION: ') ||
    (street && street !== line) ||
    !card
  )
    throw Error('Incomplete or conflicting Auditor parcel, card or address on ' + mode)
  address(line.slice(17))
  return line
}
const modes = ['profileall', 'land', 'value_hist', 'sales']
function page(name, pin, year) {
  const prior = name === 'prior' || name === 'detail'
  const mode = { prior: 'profileall', detail: 'treas_detail' }[name] || name
  const roll = prior ? String(+year - 1) : year
  return { mode, roll, params: query(mode, pin, roll) }
}
export async function fetch({ input, params, tools }) {
  const pin = input?.parcel_id
  if (
    typeof pin !== 'string' ||
    !pinPattern.test(pin) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only parcel_id')
  const year = String(new Date().getUTCFullYear())
  let street
  const tasks = modes.map((name) => ({ name, card: 1 }))
  for (const { name, card, next } of tasks) {
    if (street) await new Promise((resolve) => setTimeout(resolve, 1800))
    const { mode, roll } = page(name.replace(/_\d+$/, ''), pin, year)
    const params = next || query(mode, pin, roll)
    const res = await tools.http.request({ url, method: 'GET', multiValueQueryString: params })
    if (res.status !== 200) throw Error('Auditor HTTP ' + res.status)
    const $ = tools.cheerio.load(res.text())
    street = identify($, mode, pin, roll, street, card)
    const following = nextCard($, mode, pin, roll, card)
    if (following) tasks.push({ name: mode + '_' + (card + 1), card: card + 1, next: following })
    await tools.capture.save(name.replaceAll('_', '-'), res)
  }
}
