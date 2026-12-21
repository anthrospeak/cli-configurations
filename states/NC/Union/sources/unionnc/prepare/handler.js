const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{8}[A-Z0-9]{0,4}$/
const missing =
  /\b(?:UNK|UNKNOWN|UNASSIGNED|UNNAMED|VACANT|TBD|NONE|NULL|NA|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|UNAVAILABLE)\b/
const suffixes =
  'Rd St Ave Blvd Cir Dr Pkwy Ln Way Pl Ter Ct Pt Trl Loop Trce Run Path Aly Cv Xing Sq Ext Hts Rdg Bnd Row Grv Mnr Crk Gln Walk Pike Park Hwy'.split(
    ' ',
  )
function street(raw, city = null, zip = null) {
  const line = clean(raw).replace(/\./g, '')
  const match =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (
    !match ||
    missing.test(line) ||
    (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || missing.test(city))) ||
    (zip !== null && !/^(?!00000|99999)\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw Error('Missing or invalid physical address')
  const parts = match[2].split(' ')
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.length > 1 && suffixes.find((x) => x.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|AND|OR|PO BOX)\b/.test(name) ||
    (!suffix && !/^(?:(?:US|NC) )?HWY \d+[A-Z]?$/.test(name)) ||
    (suffix && /\b\d+\b/.test(name) && !/^((?:US|NC) )?HWY \d+[A-Z]?$/.test(name))
  )
    throw Error('Ambiguous physical street')
  return {
    country_code: 'US',
    county_name: 'Union',
    state_code: 'NC',
    street_number: match[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: match[3] || null,
    route_number: null,
    city_name: city,
    postal_code: zip?.slice(0, 5) ?? null,
    plus_four_postal_code: zip?.split('-')[1] ?? null,
  }
}

const endpoint = 'https://unionnc.devnetwedge.com/parcel/view/'
function overview($, id) {
  const box = $('#Overview2')
  function label(name) {
    const e = box.find('.inner-label').filter((_, x) => clean($(x).text()) === name)
    if (e.length !== 1) throw Error('Missing or repeated ' + name)
    return e.next()
  }
  const year = clean(label('TAX YEAR').children('span').text())
  if (
    !parcelPattern.test(id) ||
    clean(label('PARCEL NUMBER').text()) !== id ||
    !/^20\d\d$/.test(year) ||
    !clean(box.find('h2').text()).includes('UNION COUNTY - PROPERTY INFORMATION') ||
    clean($('title').text()) !== 'PARCEL DETAILS FOR ' + id
  )
    throw Error('Unexpected Union tax parcel or year')
  const text = (name) => clean(label(name).text())
  const raw = text('PHYSICAL ADDRESS')
  const end = /^(.+) NC (\d{5}(?:-\d{4})?)$/.exec(raw)
  if (!end) throw Error('Missing Union physical city/state/ZIP')
  const parts = end[1].split(' ')
  const possibilities = []
  for (let i = 2; i < parts.length; i++) {
    const city = parts.slice(i).join(' ')
    if (/^(?:UNIT|APT|STE|SUITE|N|S|E|W|NE|NW|SE|SW)\b/.test(city)) continue
    try {
      possibilities.push(street(parts.slice(0, i).join(' '), city, end[2]))
    } catch {}
  }
  if (possibilities.length !== 1) throw Error('Missing or ambiguous physical address')
  return { text, year: +year, address: possibilities[0] }
}

function parcelId(input, params) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length ||
    typeof input.parcel_id !== 'string' ||
    !parcelPattern.test(input.parcel_id)
  )
    throw Error('Only parcel_id as a Union parcel number string is supported')
  return input.parcel_id
}

async function acquireParcel({ input, params, tools }) {
  const id = parcelId(input, params)
  let response = await tools.http.get(endpoint + id)
  if (response.status === 302) {
    const location = response.headers.location
    const path = '/parcel/view/' + id + '/'
    if (!location?.startsWith(path) && !location?.startsWith(endpoint + id + '/'))
      throw Error('Unexpected Union tax redirect')
    const year = location.split('/').at(-1)
    if (!/^20\d{2}$/.test(year) || ![path + year, endpoint + id + '/' + year].includes(location))
      throw Error('Unexpected tax roll redirect')
    response = await tools.http.get(endpoint + id + '/' + year)
  }
  if (response.status !== 200) throw Error('Union tax inquiry HTTP ' + response.status)
  const info = overview(tools.cheerio.load(response.text()), id)
  if (response.url !== endpoint + id && response.url !== endpoint + id + '/' + info.year)
    throw Error('Mismatched roll year')
  await tools.capture.save('parcel', response)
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
