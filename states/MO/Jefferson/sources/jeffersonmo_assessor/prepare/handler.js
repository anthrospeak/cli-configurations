const root = 'https://jeffersonmo-assessor.devnetwedge.com/parcel/view/'
const panel = '#OverviewJeffersonAssessor'
const label = 'PHYSICAL ADDRESS'
const clean = (s) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : '')
const valid = (id) => typeof id === 'string' && /^(?!0+$)\d{14}(?:\d{2})?$/.test(id)
function mask(id) {
  return id.replace(
    /^(..)(.)(.)(..)(.)(.)(...)(...)(..)?$/,
    (_, a, b, c, d, e, f, g, h, i) =>
      a + '-' + b + '.' + c + '-' + d + '.' + e + '-' + f + '-' + g + '-' + h + (i ? '.' + i : ''),
  )
}
function site(line, city, zip, legal, classification) {
  const bad =
    /\b(UNKNOWN|UNK|NONE|TBD|UNASSIGNED|REDACTED|VACANT|NULL|NA|UNAVAILABLE|PENDING|TEMPORARY|UNNAMED|WITHHELD|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|ADDRESS|TEST|NO NAME|PO BOX|P O BOX|MULTIPLE|VARIOUS|CONFIDENTIAL|MISSING|X+)\b/
  const m = /^([1-9]\d{0,5}[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
    clean(line).replaceAll('.', ''),
  )
  if (
    !m ||
    bad.test(m[0]) ||
    bad.test(city) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^63[06]\d\d(-\d{4})?$/.test(zip)
  )
    throw Error('Missing or placeholder situs')
  const words = m[2].split(' '),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words.at(-1)) && words.length > 2 ? words.pop() : null
  const types =
    'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Lndg Park Pkwy Pl Rd Rdg Run Sq St Ter Trl Way Xing Pt Path Trce Hts Grv Gln Holw Crk'.split(
      ' ',
    )
  const full = {
    ROAD: 'RD',
    STREET: 'ST',
    LANE: 'LN',
    DRIVE: 'DR',
    CIRCLE: 'CIR',
    COURT: 'CT',
    TRAIL: 'TRL',
    AVENUE: 'AVE',
    PLACE: 'PL',
    LANDING: 'LNDG',
  }
  const last = words.at(-1),
    suffix = types.find((t) => t.toUpperCase() === (full[last] || last))
  if (suffix) words.pop()
  const name = words.join(' ')
  const route =
    /^(?:OLD )?(?:STATE |US |MO )?(?:ROAD|HWY|HIGHWAY|ROUTE) (\d+[A-Z]?|[A-Z]{1,2})$/.exec(name)
  if (
    (!suffix && !route) ||
    !/[A-Z]/.test(name) ||
    !/^[-A-Z0-9 ']+$/.test(name) ||
    /\b(LOT|UNIT|APT|STE|SUITE|BLDG|AND|OR|FL|FLOOR|DR|RD|CT|LN|AVE|BLVD|STREET|DRIVE|N|NE|E|SE|S|SW|W|NW)\b/.test(
      name,
    ) ||
    (!route && /\b\d+\b/.test(name))
  )
    throw Error('Ambiguous site street or unit')
  let unit = m[3] || null
  if (/^CONDO/.test(classification) || /\bCONDO(?:MINIUM)?\b/.test(legal)) {
    const units = [...legal.matchAll(/\bUNIT\s+([A-Z0-9-]+)\b/g)]
    const bldg = /\bBLDG (\d+)\b/.exec(legal)?.[1]
    if (units.length !== 1 || /\bUNITS\b|\bUNIT [A-Z0-9-]+ (?:&|AND|THRU) /.test(legal))
      throw Error('Ambiguous condominium unit')
    const code = units[0][1],
      letter = /[A-Z]$/.exec(m[1])?.[0]
    if ((unit && unit !== code) || (letter && letter !== code && (!bldg || bldg + letter !== code)))
      throw Error('Conflicting condominium unit')
    unit = code
  }
  if (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit)))
    throw Error('Invalid unit')
  return {
    street_number: m[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: route?.[1] || null,
    unit_identifier: unit,
    city_name: city || null,
    state_code: 'MO',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    county_name: 'Jefferson',
    country_code: 'US',
  }
}
function table($, selector, header) {
  const t = $(selector)
  const values = (nodes) => nodes.toArray().map((el) => clean($(el).text()))
  if (t.length !== 1 || values(t.find('thead th')).join('|') !== header)
    throw Error('Unexpected columns in ' + selector)
  return t
    .find('tbody tr')
    .toArray()
    .map((tr) => {
      const row = values($(tr).children('td'))
      if (row.length !== header.split('|').length) throw Error('Incomplete row in ' + selector)
      return row
    })
}
function overview($, id, prior) {
  const box = $(panel)
  function field(label) {
    const key = box.find('.inner-label').filter((_, el) => clean($(el).text()) === label)
    if (key.length !== 1 || !key.next().hasClass('inner-value'))
      throw Error('Missing or duplicate ' + label)
    return key.next()
  }
  const text = (k) => clean(field(k).text())
  const year = clean(field('TAX YEAR').children('span').text())
  if (
    !valid(id) ||
    box.length !== 1 ||
    text('PARCEL NUMBER') !== mask(id) ||
    clean($('title').text()) !== 'PARCEL DETAILS FOR ' + id ||
    !clean($('body').text()).includes('JEFFERSON COUNTY PROPERTY TAX INQUIRY') ||
    !/^20\d\d$/.test(year)
  )
    throw Error('Wrong Jefferson parcel or tax year')
  const years = field('TAX YEAR')
    .find('a')
    .toArray()
    .map((el) => {
      const y = clean($(el).text()).match(/^TAX YEAR (20\d\d)$/)?.[1]
      if (!y || $(el).attr('href') !== '/parcel/view/' + id + '/' + y)
        throw Error('Wrong annual link')
      return y
    })
  if (
    !years.includes(year) ||
    new Set(years).size !== years.length ||
    (!prior && years.some((y) => y > year))
  )
    throw Error('Inconsistent annual menu')
  const rows = table(
    $,
    '#Legal1 table',
    'LEGAL DESCRIPTION|SECTION/TOWNSHIP/RANGE|PLAT DOCUMENT NUMBER|PLAT BOOK|PLAT PAGE|PLAT DATE',
  )
  if (rows.length !== 1 || !rows[0][0]) throw Error('Missing or ambiguous legal')
  const [legal, str] = rows[0],
    classification = text('CLASS')
  const raw = field(label).text().trim()
  const m = /^([^\r\n]+)\r?\n\s*([^,\r\n]+),\s*MO\s+(\d{5}(?:-\d{4})?)$/i.exec(raw)
  if (!m && (raw || !prior)) throw Error('Missing or ambiguous physical address')
  const address = m ? site(m[1], clean(m[2]), m[3], legal, classification) : null
  return { address, legal, str, classification, year, years, text, field }
}
async function page(tools, id, year) {
  const url = root + id
  let res = await tools.http.get(year ? url + '/' + year : url)
  if (!year && res.status === 302) {
    const dest = res.headers.location,
      y = dest?.split('/').at(-1)
    if (!/^20\d\d$/.test(y) || !['/parcel/view/' + id + '/' + y, url + '/' + y].includes(dest))
      throw Error('Unexpected parcel redirect')
    res = await tools.http.get(url + '/' + y)
  }
  if (res.status !== 200) throw Error('Jefferson parcel HTTP ' + res.status)
  if (/token|sessionid|set-cookie|password|bearer|api_key|csrf/i.test(res.text()))
    throw Error('Unexpected session data')
  const info = overview(tools.cheerio.load(res.text()), id, !!year)
  if (
    (year && year !== info.year) ||
    (res.url !== url + '/' + info.year && (year || res.url !== url))
  )
    throw Error('Wrong year or URL')
  return { info, res }
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params ?? {}).length)
    throw Error('Expected only a 14 or 16 digit Jefferson parcel_id string')
  const { info, res } = await page(tools, id)
  await tools.capture.save('parcel', res)
  // Follow only the annual links on this parcel's own tax year menu.
  const prior = info.years.filter((y) => y !== info.year)
  for (let i = 0; i < prior.length; i += 2) {
    const pages = await Promise.all(prior.slice(i, i + 2).map((y) => page(tools, id, y)))
    for (const p of pages) await tools.capture.save('year' + p.info.year, p.res)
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
