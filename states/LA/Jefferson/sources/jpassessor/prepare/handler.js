const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:NOT AVAILABLE|NO SITUS|UNDETERMINED|UNDEFINED|UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO STREET|NO NAME|N\/?A|NOT APPLICABLE|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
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
    ...(county ? { county_name: 'Jefferson' } : {}),
    country_code: 'US',
  }
}

const endpoint = 'https://www.jpassessor.net/Parcel/Details'
function query(id) {
  if (typeof id !== 'string' || !/^\d{10}$/.test(id) || /^0+$/.test(id))
    throw Error('Expected ten-digit assessment number')
  return {
    url: endpoint,
    method: 'GET',
    multiValueQueryString: { ParcelID: [id], parcelTypeId: ['11'] },
  }
}
function card($, id) {
  const main = $('#printContents')
  const heading = clean(main.find('.card-header').text())
  const year =
    /^JEFFERSON PARISH ASSESSOR\s*(20\d\d) (?:PRELIMINARY |FINAL )?ASSESSMENT LISTING$/.exec(
      heading,
    )
  if (main.length !== 1 || !year || $('input[type=hidden]').length)
    throw Error('Missing or unexpected assessment listing')
  const fields = new Map()
  main.find('.card-body h5').each((_, el) => {
    const label = clean($(el).text())
    if (fields.has(label)) throw Error('Conflicting ' + label)
    const values = []
    for (let n = el.nextSibling; n && n.name !== 'h5'; n = n.nextSibling) {
      if (n.type === 'text') values.push(n.data)
      else if (n.name !== 'br') throw Error('Unexpected assessment markup')
    }
    fields.set(label, clean(values.join(' ')))
  })
  if (fields.get('PARCEL #') !== id || fields.get('TYPE') !== 'REAL') throw Error('Parcel mismatch')
  const tables = new Map()
  // The deed and ownership tables share an HTML id. Check the actual headings.
  main.find('table').each((_, t) => {
    const cells = (row, tag) =>
      $(row)
        .children(tag)
        .toArray()
        .map((c) => clean($(c).text()))
    const columns = cells($(t).find('thead tr').first(), 'th')
    const header = columns.join('|')
    if (tables.has(header)) throw Error('Duplicate assessment table')
    const rows = $(t)
      .find('tbody tr')
      .toArray()
      .map((row) => cells(row, 'td'))
    if (rows.some((row) => row.length !== columns.length)) throw Error('Malformed assessment table')
    tables.set(header, rows)
  })
  const components = tables.get('PROPERTY CLASS|ASSESSED VALUE|MARKET VALUE|UNITS')
  const deeds = tables.get('DEED#|TYPE|DATE|AMOUNT|BOOK')
  const owners = tables.get('HOMESTEAD?|NAME|PRIMARY|% OWNERSHIP|FROM|TO|ADDRESS')
  const places = tables.get('SUBDIVISION|BLOCK|LOT')
  if (!components?.length || !owners || !places || !deeds || places.length > 1)
    throw Error('Incomplete assessment listing')
  const legal = fields.get('LEGAL') || null
  const condo = components.some((row) => row[0] === 'CONDOMINIUM')
  const units = [...(legal || '').matchAll(/\bUNIT(?:\s+|#)\s*#?([A-Z0-9-]+)\b/g)].map((m) => m[1])
  if (
    units.length > 1 ||
    /\bUNIT\s+(?:NO\.?|NUMBER|[A-Z0-9-]+[,\/&][A-Z0-9-]+)\b/.test(legal) ||
    /\bUNITS\b|\bUNIT\s+\S+\s+(?:AND|&|THRU)\b/.test(legal)
  )
    throw Error('Multiple units')
  const site = address(fields.get('PHYSICAL ADDRESS'), null, null, units[0])
  const platted = /^LOT ([A-Z0-9-]+) (?:SQ|BLK|BLOCK) ([A-Z0-9-]+)\b/.exec(legal)
  if (platted && places.length === 1) {
    const [, block, lot] = places[0]
    const key = (s) => s.replaceAll('-', '')
    if ((lot && key(lot) !== key(platted[1])) || (block && key(block) !== key(platted[2])))
      throw Error('Conflicting plat location')
  }
  if ((condo || /\bCONDO(?:MINIUM)?\b/.test(legal)) && !site.unit_identifier)
    throw Error('Condo requires unit')
  const current = owners.filter((o) => !o[5])
  const primary = current.filter((o) => o[2] === 'YES')
  if (primary.length !== 1 || primary[0][1] !== fields.get('PRIMARY OWNER'))
    throw Error('Conflicting primary owner')
  return { id, year: Number(year[1]), site, components, deeds, places, legal, condo, current }
}

function cents(s) {
  if (!/^\d+\.\d{2}$/.test(s) || !Number.isSafeInteger(Number(s.replace('.', ''))))
    throw Error('Invalid amount')
  return Number(s.replace('.', ''))
}
function assessment({ components, year }) {
  const total = components.at(-1),
    parts = components.slice(0, -1)
  if (!parts.length || total[0] !== 'TOTAL' || parts.some((p) => p[0] === 'TOTAL'))
    throw Error('Invalid assessment components')
  const sum = (items, col) => items.reduce((s, row) => s + cents(row[col]), 0)
  for (const col of [1, 2, 3])
    if (sum(parts, col) !== cents(total[col])) throw Error('Values or units do not reconcile')
  const land = parts.filter((r) =>
    /^(?:RESIDENTIAL SUBDIVISION LOT|RESIDENTIAL ACREAGE\b.*|COMMERCIAL LOT)$/.test(r[0]),
  )
  const improvements = parts.filter((r) =>
    /^(SINGLE FAMILY RESIDENCE|CONDOMINIUM|DUPLEX|COMMERCIAL BUILDING)$/.test(r[0]),
  )
  const known = land.length + improvements.length === parts.length
  return {
    tax_year: year,
    property_land_amount: known && land.length ? sum(land, 1) / 100 : null,
    property_building_amount: known && improvements.length ? sum(improvements, 1) / 100 : null,
    property_assessed_value_amount: cents(total[1]) / 100,
    property_market_value_amount: cents(total[2]) / 100,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
}

function transfers({ deeds, year, places, legal, condo }) {
  const seen = new Set()
  const rows = []
  for (const [raw, type, when, amount, ref] of deeds) {
    // The owner table also tracks assessment changes. Only dated conveyance entries identify transfers.
    if (
      ![
        'SALE',
        'DONATION',
        'QUIT CLAIM',
        'QUITCLAIM',
        'SUCCESSION',
        'CASH SALE',
        'ACT OF SALE',
        'EXCHANGE',
        'SHERIFF SALE',
        'TAX SALE',
        'PARTITION',
      ].includes(type)
    )
      continue
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(when)
    if (!m) throw Error('Undated deed')
    const date = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    if (
      date < '1900-01-02' ||
      Number(m[3]) > year ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw Error('Invalid transfer date')
    const number = raw.replace(/\.$/, '')
    if (!/^\d+$/.test(number) || !/[1-9]/.test(number) || seen.has(number))
      throw Error('Invalid or duplicate deed number')
    seen.add(number)
    const deed = { instrument_number: number }
    const book = /^(\d+)\/(\d+)$/.exec(ref)
    if (book) {
      deed.book = book[1]
      deed.page = book[2]
    }
    if (type.startsWith('QUIT')) deed.deed_type = 'Quitclaim Deed'
    if (type === 'DONATION') deed.deed_type = 'Gift Deed'
    if (type === 'TAX SALE') deed.deed_type = 'Tax Deed'
    if (type === 'SHERIFF SALE') deed.deed_type = "Sheriff's Deed"
    const value = { ownership_transfer_date: date }
    const price = cents(amount) / 100
    // Only an ordinary sale on a single described lot or individual condo unit.
    const single =
      places.length === 1 &&
      (legal?.match(/\bPARCEL\b/g) || []).length < 2 &&
      !/\b(?:TRACTS?|PARCELS|MULTIPLE|PORTION|PARTIAL|ALSO|OTHER LOT|ET AL)\b/.test(legal) &&
      (condo
        ? /\bCONDO(?:MINIUM)? UNIT [A-Z0-9-]+ PLUS AN UNDIV/.test(legal)
        : /^LOT [A-Z0-9-]+ (?:SQ|BLK|BLOCK|PLOT)\b/.test(legal) &&
          !/\bLOTS?\b/.test(legal.slice(4)))
    if (single && ['SALE', 'CASH SALE', 'ACT OF SALE'].includes(type) && price >= 1000)
      value.purchase_price_amount = price
    rows.push({ value, deed })
  }
  return rows.sort((a, b) =>
    b.value.ownership_transfer_date.localeCompare(a.value.ownership_transfer_date),
  )
}

async function acquireParcel({ input, tools, params }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id is supported')
  const id = input.parcel_id

  const reply = await tools.http.request(query(id))
  if (reply.status !== 200) throw Error('Assessor HTTP ' + reply.status)
  if (/__RequestVerificationToken|sessionid|access_token|set-cookie/i.test(reply.text()))
    throw Error('Unexpected session data')
  const record = card(tools.cheerio.load(reply.text()), id)
  assessment(record)
  transfers(record)
  await tools.capture.save('parcel', reply)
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
