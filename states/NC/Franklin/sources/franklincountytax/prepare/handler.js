const modes = ['profileall', 'valuesall', 'sales', 'residential', 'oby']
const url = 'https://www.franklincountytax.us/datalets/datalet.aspx'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const valid = (id) => typeof id === 'string' && /^(?!000000|999999)\d{6}$/.test(id)
function fields($, name) {
  const table = $('table[id="' + name + '"]')
  if (table.length !== 1) throw Error('Missing or conflicting ' + name)
  const out = Object.create(null)
  table.find('tr').each((_, r) => {
    const label = $(r).children('td.DataletSideHeading'),
      cells = $(r).children('td.DataletData')
    if (!label.length && !cells.length && !clean($(r).text())) return
    const k = clean(label.text())
    if (!k || label.length !== 1 || cells.length !== 1 || k in out)
      throw Error('Ambiguous ' + name + ' field ' + k)
    out[k] = clean(cells.text())
  })
  return out
}
function address(line, city, state, postal, unit) {
  const bad =
    /\b(?:UNASSIGNED|TBD|NO NAME|UNKNOWN|UNNAMED|UNAVAILABLE|NONE|NA|NULL|MISSING|UNDEFINED|TEST|VARIOUS|MULTIPLE|VACANT|NOT ASSIGNED|ADDRESS|REDACTED|UNDETERMINED|NOT AVAILABLE|UNK|X+)\b/i
  const m = /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9][A-Z0-9 '.-]+)$/.exec(line)
  const zip = /^(\d{5})(?:-(\d{4})?)?$/.exec(postal)
  if (
    !m ||
    /^99999/.test(m[1]) ||
    bad.test(line + ' ' + city + ' ' + unit) ||
    !zip ||
    /^(00000|99999)$/.test(zip[1]) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^(?:[A-Z0-9]+(?:-[A-Z0-9]+)?)?$/.test(unit) ||
    /\b(?:APT|UNIT|STE|SUITE|BLDG|LOT|PO BOX|P O BOX|AND|OR)\b/.test(m[2])
  )
    throw Error('Missing or ambiguous address')
  const tokens = m[2].split(' ')
  const dir = (x) => /^(N|E|S|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(tokens.at(-1)) ? tokens.pop() : null
  const suffix =
    'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'
      .split(' ')
      .find((s) => s.toUpperCase() === tokens.at(-1))
  if (!suffix) throw Error('Unresolved street suffix or unit')
  tokens.pop()
  const pre = dir(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/[A-Z]/.test(name) ||
    tokens.some(dir) ||
    tokens.some((x) => /^(?:RD|STREET|DR|LN|CT|AVE)$/.test(x))
  )
    throw Error('Ambiguous street')
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    city_name: city,
    state_code: state,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    route_number: null,
    country_code: 'US',
  }
}
function situs(p) {
  if (!/^\d{4}-\d\d-\d{4}$/.test(p.PIN) || !Object.hasOwn(p, 'Unit') || !/^27\d{3}/.test(p['Zip Code']))
    throw Error('Incomplete Franklin parcel')
  return {
    ...address(p['Physical Address'], p.City, 'NC', p['Zip Code'], p.Unit),
    county_name: 'Franklin',
  }
}
function verify($, id, mode, year, n) {
  if (
    !valid(id) ||
    !/^20\d\d$/.test(year) ||
    !$('title').text().includes('Franklin County Public Access') ||
    clean($('td.DataletHeaderTop[align=left][colspan="2"]').text()) !== 'PARCEL ID: ' + id ||
    clean($('td.DataletHeaderTop[align=right]').text()) !== 'Tax Year: ' + year ||
    /withheld|protected by request|test parcel/i.test($('.holder,td.DataletHeaderBottom').text())
  )
    throw Error('Missing or inconsistent Franklin parcel header')
  for (const [key, value] of Object.entries({
    hdJur: '035',
    hdTaxYear: year,
    hdMode: mode.toUpperCase(),
    hdPin: id,
    hdXPin: id,
    hdCard: String(n),
  })) {
    const field = $('input[id="' + key + '"]')
    if (field.length !== 1 || field.attr('value') !== value) throw Error('Inconsistent Franklin ' + key)
  }
  if (mode === 'profileall') situs(fields($, 'Parcel'))
}
// Follow only the next card link on this parcel's own datalet.
function next($, mode, id, year, n) {
  const anchors = $('a.NavArrows[title="next page"]')
  const counts = [...clean($('.holder').text()).matchAll(/\b(\d+) of (\d+)\b/g)]
  if (counts.length > 1 || anchors.length > 1 || (!counts.length && (n > 1 || anchors.length)))
    throw Error('Ambiguous card navigation')
  if (!counts.length) return null
  const [, page, count] = counts[0]
  if (+page !== n || +count < n || +count > 80 || Boolean(anchors.length) !== n < +count)
    throw Error('Incomplete card sequence')
  if (!anchors.length) return null
  const href = anchors.attr('href') || ''
  const m =
    /^\.\.\/Datalets\/Datalet\.aspx\?mode=(\w+)&UseSearch=no&pin=(\d+)&jur=035&taxyr=(\d{4})&card=(\d+)&item=(\d+)&State=([\d|]+)&items=(\d+)$/i.exec(
      href,
    )
  if (!m || m[1] !== mode || m[2] !== id || m[3] !== year || +m[4] !== n + 1 || m[5] !== m[7])
    throw Error('Conflicting card link')
  return { jur: ['035'], taxyr: [year], card: [m[4]], item: [m[5]], State: [m[6]], items: [m[7]] }
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params ?? {}).length)
    throw Error('Supply only a six-digit Franklin parcel_id string')
  let year
  for (const mode of modes) {
    let extra = {}
    for (let n = 1; extra; n++) {
      const q = { mode: [mode], UseSearch: ['no'], pin: [id], ...extra }
      const r = await tools.http.request({ url, method: 'GET', multiValueQueryString: q })
      if (r.status !== 200) throw Error('Franklin ' + mode + ' HTTP ' + r.status)
      const $ = tools.cheerio.load(r.text())
      year ??= $('#hdTaxYear').attr('value')
      verify($, id, mode, year, n)
      extra = next($, mode, id, year, n)
      await tools.capture.save(mode + (n === 1 ? '' : n), r)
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
