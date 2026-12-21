const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:0+ ADDRESS|UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO NAME|N\/?A|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
function address(line, city = null, zip = null, unit = null, county = true, allowBare = false) {
  const text = clean(line).replaceAll('.', '')
  const marker = /(?: (?:APT |UNIT |STE |SUITE |# ?)|#)([0-9A-Z-]+)$/
  const inline = marker.exec(text)?.[1]
  unit = clean(unit).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '') || null
  if (inline && unit && unit !== inline) throw Error('Conflicting units')
  unit = unit || inline || null
  const parts = text.replace(marker, '').split(' '),
    number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const pre = parts.length > 2 ? dir(parts[0]) : null
  if (pre) parts.shift()
  const post = parts.length > 2 ? dir(parts.at(-1)) : null
  if (post) parts.pop()
  const aliases = {
    ROAD: 'Rd',
    STREET: 'St',
    AVENUE: 'Ave',
    DRIVE: 'Dr',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    HIGHWAY: 'Hwy',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    AV: 'Ave',
  }
  const suffix =
    aliases[parts.at(-1)] ||
    'Rd St Ave Dr Ln Blvd Hwy Ct Cir Pl Ter Pkwy Trl Trce Way Loop Cv Sq Park Pt Run Xing Pass Walk Path Bnd Plz Aly Row Rdg Gln Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (!suffix &&
      !(allowBare && parts.length === 1 && /^[A-Z]{3,}$/.test(name)) &&
      !/^RUE [A-Z]+$/.test(name)) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(text) ||
    parts.some((s) => /^(N|S|E|W|NE|NW|SE|SW|BLDG|APT|UNIT|STE|SUITE|FLOOR)$/.test(s)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit))) ||
    (city !== null && (bad.test(city) || !/^[A-Z][A-Z '-]+$/.test(city))) ||
    (zip !== null && !/^\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw Error('Missing or ambiguous address')
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: 'LA',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    ...(county ? { county_name: 'Orleans' } : {}),
    country_code: 'US',
  }
}

const url = 'https://taxbills.nola.gov/api/query'
function query(id) {
  if (typeof id !== 'string' || !/^[1-9]\d[\dW]\d{6}$/.test(id))
    throw Error('Expected Orleans tax bill number')
  return { text: [id] }
}
function situs(line) {
  // Condo units follow the street suffix on the printed Property Location.
  const m = /^(.+ (?:ST|AV|AVE|DR|PL|BLVD|RD|LN|CT)) ([A-Z]*\d+[A-Z]*)$/.exec(clean(line))
  return address(m ? m[1] : line, null, null, m?.[2])
}
function bills(data, id) {
  if (!Array.isArray(data.data) || !data.count || data.count !== data.data.length)
    throw Error('Missing or incomplete tax bills')
  // Personal-property (B1) and real-estate (R1) accounts can share
  // the same number. Only R1 real-estate bills belong to this history.
  if (
    data.data.some((a) =>
      a.FormType === 'B1'
        ? ![id, id + 'P'].includes(a.ACCOUNT)
        : a.FormType !== 'R1' || a.ACCOUNT !== id,
    )
  )
    throw Error('Ambiguous account search')
  const rows = data.data.filter((a) => a.FormType === 'R1')
  if (!rows.length) throw Error('No real-estate bills')
  const urls = new Set(),
    site = situs(rows[0].Property)
  return rows.map((a) => {
    if (
      a.ACCOUNT !== id ||
      !/^20\d\d$/.test(a.TaxYear) ||
      !/^R\d$/.test(a.FormType) ||
      !new RegExp('^' + id + '(?:_\\d+)?\\.pdf$').test(a.FILENAME) ||
      JSON.stringify(situs(a.Property)) !== JSON.stringify(site)
    )
      throw Error('Conflicting parcel, year, bill or property location')
    const href = 'https://taxbills.nola.gov/pdfs/' + a.TaxYear + '/' + a.FILENAME
    if (urls.has(href)) throw Error('Duplicate tax file')
    urls.add(href)
    return { site, href, year: Number(a.TaxYear), line: clean(a.Property) }
  })
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id accepted')
  const id = input.parcel_id
  const r = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(id) })
  if (r.status !== 200) throw Error('Tax index HTTP ' + r.status)
  const list = bills(r.json(), id)
  await tools.capture.save('index', r)
  for (const [i, b] of list.entries()) {
    const doc = await tools.http.request({ method: 'GET', url: b.href })
    if (doc.status !== 200) throw Error('Bill HTTP ' + doc.status)
    await tools.capture.save('bill' + i, doc)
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
