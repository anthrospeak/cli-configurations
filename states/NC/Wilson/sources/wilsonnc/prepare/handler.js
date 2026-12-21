const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0000|9999)\d{4}-\d{2}-\d{4}\.\d{3}$/
const missing =
  /\b(?:REDACTED|VARIOUS|TEST|MISSING|X+|UNDETERMINED|NO PHYSICAL ADDRESS|UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(raw, city, zip, unit) {
  const line = clean(raw).replace(/\./g, '')
  const part =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  city = clean(city)
  zip = clean(zip)
  unit = clean(unit).replace(/^#\s*/, '')
  if (
    !part ||
    /^99999/.test(part[1]) ||
    missing.test(line) ||
    missing.test(city) ||
    missing.test(unit) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:APT|SUITE|UNIT|STE|N|S|E|W|NE|NW|SE|SW)\b/.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (unit && part[3] && unit !== part[3]) ||
    /^0+$/.test(part[3] || unit)
  )
    throw Error('Invalid Wilson situs or conflicting unit')
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:RD|DR|LN|CT|AVE)\b/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) &&
      !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name) &&
      !(suffix === 'Hwy' && /^(?:US|NC) \d+[A-Z]?$/.test(name)))
  )
    throw Error('Ambiguous street')
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Wilson',
    street_number: part[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: part[3] || unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  }
}

function selector(input, params) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {}).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !parcelPattern.test(input.parcel_id)
  )
    throw Error('Expected only a formatted Wilson parcel_id string')
  return input.parcel_id.replace(/[-.]/g, '')
}

const endpoint = 'https://wilsonnc.devnetwedge.com/parcel/view/'
function physical(raw) {
  const m = /^(.+) NC(?: (\d{5}(?:-\d{4})?))?$/.exec(clean(raw))
  if (!m) throw Error('Missing physical address')
  const words = m[1].split(' '),
    possibilities = []
  for (let i = 2; i <= words.length; i++) {
    try {
      possibilities.push(street(words.slice(0, i).join(' '), words.slice(i).join(' '), m[2]))
    } catch {}
  }
  if (possibilities.length !== 1) throw Error('Ambiguous physical address')
  return possibilities[0]
}
function overview($, id, current) {
  const box = $('#Overview2')
  function label(key) {
    const e = box.find('.inner-label').filter((_, x) => clean($(x).text()) === key)
    if (e.length !== 1) throw Error('Missing or duplicate ' + key)
    return e.next()
  }
  const text = (k) => clean(label(k).text())
  const year = clean(label('TAX YEAR').children('span').text())
  if (
    !/^(?!0000|9999)\d{13}$/.test(id) ||
    text('PARCEL NUMBER') !== id.slice(0, 10) + '.' + id.slice(10) ||
    !/^20\d\d$/.test(year) ||
    clean($('title').text()) !== 'PARCEL DETAILS FOR ' + id ||
    !clean($('body').text()).includes('WILSON COUNTY PROPERTY TAX INQUIRY')
  )
    throw Error('Unexpected county, parcel or year')
  const years = box
    .find('.tax-year-dropdown a')
    .toArray()
    .map((x) => {
      const m = /^TAX YEAR (20\d\d)$/.exec(clean($(x).text()))
      if (!m || $(x).attr('href') !== '/parcel/view/' + id + '/' + m[1])
        throw Error('Invalid parcel history link')
      return m[1]
    })
  if (
    !years.includes(year) ||
    new Set(years).size !== years.length ||
    (!current && years.some((y) => y > year))
  )
    throw Error('Duplicate roll year')
  const address = text('PHYSICAL ADDRESS')
  // Linked older rolls also use the abbreviated AV. Do not change the current situs.
  const historical = current && year < current.year
  const site = physical(historical ? address.replace(/ AV /, ' AVE ') : address)
  return { year, text, years, site }
}
function checkSite(site, next) {
  const pre = 'street_pre_directional_text',
    post = 'street_post_directional_text'
  // Old rolls sometimes move the sole compass direction across the street.
  // Require agreement on every other field including the city and unit.
  if (
    site.city_name &&
    site.city_name === next.city_name &&
    !site[pre] &&
    site[post] &&
    !next[post] &&
    next[pre] === site[post] &&
    Object.keys(site).every((k) => k === pre || k === post || site[k] === next[k])
  )
    return
  for (const key in site) {
    // A linked older roll can lack a directional. Never accept a different
    // directional, street, number or unit. The current roll alone supplies situs.
    if (
      (key === 'street_pre_directional_text' || key === 'street_post_directional_text') &&
      !next[key] &&
      site[key] &&
      site.city_name &&
      site.city_name === next.city_name
    )
      continue
    if (
      site[key] !== next[key] &&
      (!['city_name', 'postal_code', 'plus_four_postal_code'].includes(key) || (site[key] && next[key]))
    )
      throw Error('Conflicting parcel situs ' + key)
  }
}

async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  let first = await tools.http.get(endpoint + id)
  if (first.status === 302) {
    const loc = first.headers.location
    const year = loc?.split('/').at(-1)
    if (
      !/^20\d\d$/.test(year) ||
      !['/parcel/view/' + id + '/' + year, endpoint + id + '/' + year].includes(loc)
    )
      throw Error('Unexpected Wilson redirect')
    first = await tools.http.get(endpoint + id + '/' + year)
  }
  function inspect(response, main) {
    if (
      response.status !== 200 ||
      /(__requestverificationtoken|csrf|sessionid|access_token)/i.test(response.text())
    )
      throw Error('Missing or unsuitable property record')
    const info = overview(tools.cheerio.load(response.text()), id, main)
    if (response.url !== endpoint + id && response.url !== endpoint + id + '/' + info.year)
      throw Error('Unexpected parcel year')
    return info
  }
  const current = inspect(first)
  await tools.capture.save('parcel', first)
  for (const year of current.years) {
    if (year === current.year) continue
    const response = await tools.http.get(endpoint + id + '/' + year)
    const row = inspect(response, current)
    if (row.year !== year) throw Error('Conflicting historical year')
    checkSite(current.site, row.site)
    await tools.capture.save('roll' + year, response)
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
