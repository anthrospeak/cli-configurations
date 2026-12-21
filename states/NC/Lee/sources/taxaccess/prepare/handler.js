// Lee County Tax Administration, NC. One parcel, current roll and its own linked cards.
const modes = ['profileall', 'full_legal', 'land_main', 'dweldat_main', 'value_history', 'sales']
const url = 'https://taxaccess.leecountync.gov/pt/datalets/datalet.aspx'
const valid = (id) => typeof id === 'string' && /^(?!0+$|9+$)\d{12}$/.test(id)
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function fields($, name) {
  const table = $('table[id="' + name + '"]')
  if (table.length !== 1) throw Error('Missing or conflicting ' + name)
  const result = Object.create(null)
  table.find('tr').each((_, row) => {
    const cells = $(row).children('td')
    if (cells.length !== 2 || !cells.eq(1).hasClass('DataletData')) return
    const label = clean(cells.eq(0).text()).replace(/:$/, '')
    const value = clean(cells.eq(1).text())
    if (!label) {
      if (value && Object.hasOwn(result, 'Notes')) result.Notes += ' ' + value
      return
    }
    if (Object.hasOwn(result, label)) throw Error('Repeated ' + name + ' field ' + label)
    result[label] = value
  })
  return result
}
const invalid =
  /\b(?:NO ADDRESS|NO NAME|NO STREET|UNKNOWN|UNASSIGNED|UNNAMED|TBD|VACANT|MISSING|TEST|VARIOUS|UNDEFINED|NONE|NULL|N A|NA|UNK|MULTIPLE|ADDRESS|NOT ASSIGNED|P O BOX|PO BOX|AND|OR|UNAVAILABLE|REDACTED|X+)\b/i
function address(line, unit) {
  const match =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z][A-Z '.-]+?)(?: (?:#|APT |UNIT |STE |SUITE )([A-Z0-9-]+))?$/.exec(line)
  if (
    !match ||
    /^99999/.test(match[1]) ||
    invalid.test(line) ||
    invalid.test(unit) ||
    (unit && match[3] && unit !== match[3])
  )
    throw Error('Missing or ambiguous property address')
  unit = unit || match[3] || ''
  if (unit && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) throw Error('Invalid unit')
  const parts = match[2].split(' ')
  const dir = (x) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(parts.at(-1)) ? parts.pop() : null
  const suffix =
    'St Way Pl Dr Cir Ln Ct Ave Pkwy Rd Blvd Trl Hwy Ter Trce Run Bnd Path Loop Walk Pt Cv Sq Xing Rdg Ext Gln Plz Pass Lndg'
      .split(' ')
      .find((x) => x.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const pre = dir(parts[0]) ? parts.shift() : null
  if (
    !parts.length ||
    parts.some(
      (x) =>
        dir(x) ||
        /^(?:APT|UNIT|STE|SUITE|LOT|BLDG|BUILDING|BOX|DR|LN|RD|CT|AVE|STREET|ROAD|DRIVE|LANE|COURT|CIRCLE)$/.test(
          x,
        ),
    ) ||
    (!suffix && parts.length < 2)
  )
    throw Error('Unresolved street or unit')
  return {
    country_code: 'US',
    county_name: 'Lee',
    state_code: 'NC',
    street_number: match[1],
    street_name: parts.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unit || null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function verify($, id, mode, n, roll) {
  const year = $('#hdTaxYear').attr('value')
  const header = clean($('td.DataletHeaderBottom[align=right]').text())
  if (
    !valid(id) ||
    !/^20\d\d$/.test(year) ||
    !clean($('title').text()).includes('Lee County Tax Administration') ||
    clean($('td.DataletHeaderTop[align=left]').text()) !== 'PARID: ' + id ||
    !header ||
    /withheld|protected by request|test parcel/i.test($('.holder').text())
  )
    throw Error('Missing or wrong Lee County parcel')
  for (const [k, v] of Object.entries({
    hdPin: id,
    hdXPin: id,
    hdJur: '000',
    hdMode: mode.toUpperCase(),
    hdCard: String(n),
    hdTaxYear: year,
  })) {
    const f = $('input[id="' + k + '"]')
    if (f.length !== 1 || f.attr('value') !== v) throw Error('Conflicting ' + k)
  }
  if (mode === 'profileall') {
    const p = fields($, 'Parcel')
    if (p['ParID / PIN'] !== id + ' /' || p['Tax Year'] !== year) throw Error('Wrong summary')
    roll.year = year
    roll.header = header
    roll.street = fields($, 'Legal')['Physical Address']
    if (
      !/^[1-9]\d* /.test(roll.street) ||
      invalid.test(roll.street) ||
      !(header === roll.street || header.startsWith(roll.street + ' '))
    )
      throw Error('Missing or inconsistent physical address')
  }
  if (year !== roll.year || header !== roll.header) throw Error('Conflicting year or situs')
  if (mode === 'full_legal') {
    const d = fields($, 'Legal Description')
    const street = d['Property Address']
    // Full Legal joins a house-number suffix that Summary prints separately.
    if (
      !street ||
      !(street === roll.street || street === roll.street.replace(/^(\d+) ([A-Z]) /, '$1$2 ')) ||
      d['Condo Bldg #'] ||
      (d['Unit #'] && d['Condo Unit #'] && d['Unit #'] !== d['Condo Unit #'])
    )
      throw Error('Conflicting legal address or unit')
    const unit = d['Unit #'] || d['Condo Unit #']
    if (clean([roll.street, d['Unit Desc'], d['Unit #']].filter(Boolean).join(' ')) !== header)
      throw Error('Unresolved header address')
    roll.address = address(street, unit)
  }
}
// Follow the displayed same-parcel navigation only.
function next($, id, mode, n, year) {
  const arrows = $('a.NavArrows[title="next page"]')
  const pages = [...clean($('.holder').text()).matchAll(/\b(\d+) of (\d+)\b/g)]
  if (!arrows.length && !pages.length && n === 1) return null
  if (
    pages.length !== 1 ||
    +pages[0][1] !== n ||
    +pages[0][2] < n ||
    arrows.length !== Number(+pages[0][2] > n)
  )
    throw Error('Broken card sequence')
  if (!arrows.length) return null
  const a =
    /^\.\.\/Datalets\/Datalet\.aspx\?mode=(\w+)&UseSearch=no&pin=(\d+)&jur=000&taxyr=(\d{4})&card=(\d+)&item=(\d+)&State=([\d|]+)&items=(\d+)$/i.exec(
      arrows.attr('href'),
    )
  if (!a || a[1] !== mode || a[2] !== id || a[3] !== year || +a[4] !== n + 1 || a[5] !== a[7])
    throw Error('Unexpected next card')
  return { jur: ['000'], taxyr: [year], card: [a[4]], item: [a[5]], State: [a[6]], items: [a[7]] }
}
async function pages(id, read) {
  const roll = {},
    records = {}
  for (const mode of modes) {
    records[mode] = []
    let extra = {}
    for (let n = 1; extra; n++) {
      const key = mode.replaceAll('_', '') + (n === 1 ? '' : n)
      const $ = await read(key, { mode: [mode], UseSearch: ['no'], pin: [id], ...extra })
      verify($, id, mode, n, roll)
      extra = next($, id, mode, n, roll.year)
      records[mode].push({ key, $ })
    }
  }
  return { roll, records }
}
async function acquireParcel({ input, params, tools, ...rest }) {
  const id = input?.parcel_id
  if (
    !valid(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length ||
    Object.keys(rest).length
  )
    throw Error('Supply only a 12-digit parcel_id string')
  await pages(id, async (key, multiValueQueryString) => {
    const r = await tools.http.request({ url, method: 'GET', multiValueQueryString })
    if (r.status !== 200) throw Error('Lee County ' + key + ' HTTP ' + r.status)
    const $ = tools.cheerio.load(r.text())
    await tools.capture.save(key, r)
    return $
  })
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
