// Report sections from propertyviewer.andersoncountysc.org for a single parcel.
const reports = {
  c: (() => {
const norm = (s) =>
  String(s ?? '')
    .trim()
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  LN: 'Ln',
  LANE: 'Ln',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  ST: 'St',
  STREET: 'St',
  TRL: 'Trl',
  TRAIL: 'Trl',
  PL: 'Pl',
  PLACE: 'Pl',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  TER: 'Ter',
  RUN: 'Run',
  LOOP: 'Loop',
  XING: 'Xing',
}
function siteAddress(raw) {
  const line = norm(raw)
  const unit = line.match(/,? (?:APT|UNIT|STE|SUITE|#) *([A-Z0-9]+(?:-[A-Z0-9]+)*)$/)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const street_post_directional_text = dir(parts.at(-1))
  if (street_post_directional_text) parts.pop()
  const route = /^(?:HWY|HIGHWAY) ([1-9]\d*[A-Z]?)$/.exec(parts.join(' '))
  const street_suffix_type = route ? null : suffix[parts.pop()]
  const street_pre_directional_text = parts.length > 1 ? dir(parts[0]) : null
  if (street_pre_directional_text) parts.shift()
  const street_name = parts.join(' ')
  if (parts.slice(0, -1).some((word, i) => !route && suffix[word] && /^\d/.test(parts[i + 1])))
    throw Error('Multiple numbered streets')
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(street_number) ||
    (!route && !street_suffix_type) ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    /(?:^| )([A-Z]|\d+)-([A-Z]|\d+)(?: |$)/.test(line) ||
    /\b(?:BLDG|BUILDING|FLOOR|ROOM|FL|APARTMENT|SUITES|UNITS|NO NAME|UNDEFINED|NOT FOUND)\b/.test(
      street_name,
    ) ||
    (!route && /\b\d+\b/.test(street_name)) ||
    /\b(?:NA|UNKNOWN|UNK|TBD|MISSING|PLACEHOLDER|REDACTED|WITHHELD|TEST|NOT ASSIGNED|NO SITUS|VARIOUS|AND|OR|STE|SUITE|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:0+|NA|UNKNOWN|NONE|NULL|TBD|TBA|UNK|UNASSIGNED|REDACTED|MISSING)$/.test(unit?.[1])
  )
    throw Error('Missing, placeholder or ambiguous Anderson property address')
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Anderson',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_pre_directional_text,
    street_post_directional_text,
    street_suffix_type,
    unit_identifier: unit?.[1] || null,
    route_number: route?.[1] || null,
  }
}
// Anderson County GIS Property Viewer. TMS is text and has variable width.
const base =
  'https://propertyviewer.andersoncountysc.org/arcgis/rest/services/PropertyViewer/MapServer/'
const validId = (id) => typeof id === 'string' && /^[1-9]\d{7,9}$/.test(id)
const byParcel = (id) => "TMS='" + id + "'"
const query = (where, geometry = false) => ({
  where: [where],
  outFields: ['*'],
  returnGeometry: [String(geometry)],
  ...(geometry ? { outSR: ['4326'] } : {}),
  f: ['json'],
})
const total = (where) => ({ where: [where], returnCountOnly: ['true'], f: ['json'] })
function features(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.some((f) => f.attributes?.TMS !== id || f.attributes.JOINFLD !== id)
  )
    throw Error('Invalid, truncated or conflicting Anderson features')
  return data.features
}
function physical(p) {
  // PHYS_ADDR is either the 25-character street or an 18-character
  // subdivision followed immediately by the fixed-width street.
  const raw = p.PHYS_ADDR
  if (typeof raw !== 'string' || !raw.trim()) throw Error('Missing physical address')
  const sub = raw.length === 43 ? raw.slice(0, 18).trim() : ''
  if (
    sub &&
    (!/^[A-Z][A-Z '&.-]*$/i.test(sub) ||
      /\b(?:UNKNOWN|NONE|UNIT|APT|TBD|NULL|UNASSIGNED)\b/i.test(sub))
  )
    throw Error('Ambiguous subdivision')
  return { address: siteAddress(raw.length === 43 ? raw.slice(18) : raw), sub }
}
function transfer(p, dated) {
  const book = dated ? p.SADEBK : p.DBOOK,
    page = dated ? p.SADEPG : p.DPAGE
  const price = dated ? p.SAPRIC : p.SALE_PRICE
  const legal = (dated ? p.SALOCA : p.DESCRIPTIO)?.trim() || null
  let date = null
  if (dated) {
    if (!Number.isSafeInteger(p.SALEDATE) || p.SALEDATE % 86400000 || p.SALEDATE <= 0)
      throw Error('Invalid sale date')
    date = new Date(p.SALEDATE).toISOString().slice(0, 10)
    if (+date.slice(0, 4) !== p.SALEYEAR) throw Error('Conflicting sale year')
  }
  if (dated && !Number.isSafeInteger(page) && page !== null) throw Error('Invalid page')
  if (price != null && (!Number.isFinite(price) || price < 0)) throw Error('Invalid sale price')
  const deed =
    typeof book === 'string' &&
    /^ *0*[1-9]\d* *$/.test(book) &&
    /^ *0*[1-9]\d* *$/.test(String(page))
      ? { book: book.trim(), page: String(page).trim() }
      : null
  const multiple =
    /\b(?:TRS|LTS|TRACTS|LOTS|PARCELS|PACKAGE|MULTI|MULTIPLE|COMBINED|BULK|GROUP SALE)\b|\w\s*[+&]\s*\w/i.test(
      legal || '',
    )
  let check = null
  if (deed && price > 0 && !multiple) {
    check = dated
      ? "SADEBK='" + book + "' AND SADEPG=" + page
      : "DBOOK='" + book + "' AND DPAGE='" + page + "'"
  }
  return { deed, date, price, legal, check }
}
function unique(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Unverified deed scope')
  return data.count === 1
}
async function records(id, get) {
  const data = await get(36, query(byParcel(id), true), 'parcel')
  const list = features(data, id)
  if (list.length !== 1 || data.spatialReference?.wkid !== 4326)
    throw Error('Expected one WGS84 parcel')
  const { attributes: p, geometry } = list[0]
  if (p.ACPASS_LOOKUP !== id.padStart(11, '0') + '00000')
    throw Error('Conflicting parcel reference')
  const site = physical(p),
    sale = transfer(p, false)
  if (sale.check && unique(await get(36, total(sale.check), 'scope'))) sale.allocated = true
  return { geometry, p, site, sale }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    !validId(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only parcel_id (Anderson TMS)')
  const id = input.parcel_id
  async function get(layer, multiValueQueryString, name) {
    const response = await tools.http.request({
      url: base + layer + '/query',
      method: 'GET',
      multiValueQueryString,
    })
    if (response.status !== 200) throw Error('Anderson GIS HTTP ' + response.status)
    const data = response.json()
    await tools.capture.save(name, response)
    return data
  }
  await records(id, get)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })(),
  s: (() => {
const norm = (s) =>
  String(s ?? '')
    .trim()
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  LN: 'Ln',
  LANE: 'Ln',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  ST: 'St',
  STREET: 'St',
  TRL: 'Trl',
  TRAIL: 'Trl',
  PL: 'Pl',
  PLACE: 'Pl',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  TER: 'Ter',
  RUN: 'Run',
  LOOP: 'Loop',
  XING: 'Xing',
}
function siteAddress(raw) {
  const line = norm(raw)
  const unit = line.match(/,? (?:APT|UNIT|STE|SUITE|#) *([A-Z0-9]+(?:-[A-Z0-9]+)*)$/)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const street_post_directional_text = dir(parts.at(-1))
  if (street_post_directional_text) parts.pop()
  const route = /^(?:HWY|HIGHWAY) ([1-9]\d*[A-Z]?)$/.exec(parts.join(' '))
  const street_suffix_type = route ? null : suffix[parts.pop()]
  const street_pre_directional_text = parts.length > 1 ? dir(parts[0]) : null
  if (street_pre_directional_text) parts.shift()
  const street_name = parts.join(' ')
  if (parts.slice(0, -1).some((word, i) => !route && suffix[word] && /^\d/.test(parts[i + 1])))
    throw Error('Multiple numbered streets')
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(street_number) ||
    (!route && !street_suffix_type) ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    /(?:^| )([A-Z]|\d+)-([A-Z]|\d+)(?: |$)/.test(line) ||
    /\b(?:BLDG|BUILDING|FLOOR|ROOM|FL|APARTMENT|SUITES|UNITS|NO NAME|UNDEFINED|NOT FOUND)\b/.test(
      street_name,
    ) ||
    (!route && /\b\d+\b/.test(street_name)) ||
    /\b(?:NA|UNKNOWN|UNK|TBD|MISSING|PLACEHOLDER|REDACTED|WITHHELD|TEST|NOT ASSIGNED|NO SITUS|VARIOUS|AND|OR|STE|SUITE|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:0+|NA|UNKNOWN|NONE|NULL|TBD|TBA|UNK|UNASSIGNED|REDACTED|MISSING)$/.test(unit?.[1])
  )
    throw Error('Missing, placeholder or ambiguous Anderson property address')
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Anderson',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_pre_directional_text,
    street_post_directional_text,
    street_suffix_type,
    unit_identifier: unit?.[1] || null,
    route_number: route?.[1] || null,
  }
}
// Anderson County GIS Property Viewer. TMS is text and has variable width.
const base =
  'https://propertyviewer.andersoncountysc.org/arcgis/rest/services/PropertyViewer/MapServer/'
const validId = (id) => typeof id === 'string' && /^[1-9]\d{7,9}$/.test(id)
const byParcel = (id) => "TMS='" + id + "'"
const query = (where, geometry = false) => ({
  where: [where],
  outFields: ['*'],
  returnGeometry: [String(geometry)],
  ...(geometry ? { outSR: ['4326'] } : {}),
  f: ['json'],
})
const total = (where) => ({ where: [where], returnCountOnly: ['true'], f: ['json'] })
function features(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.some((f) => f.attributes?.TMS !== id || f.attributes.JOINFLD !== id)
  )
    throw Error('Invalid, truncated or conflicting Anderson features')
  return data.features
}
function physical(p) {
  // PHYS_ADDR is either the 25-character street or an 18-character
  // subdivision followed immediately by the fixed-width street.
  const raw = p.PHYS_ADDR
  if (typeof raw !== 'string' || !raw.trim()) throw Error('Missing physical address')
  const sub = raw.length === 43 ? raw.slice(0, 18).trim() : ''
  if (
    sub &&
    (!/^[A-Z][A-Z '&.-]*$/i.test(sub) ||
      /\b(?:UNKNOWN|NONE|UNIT|APT|TBD|NULL|UNASSIGNED)\b/i.test(sub))
  )
    throw Error('Ambiguous subdivision')
  return { address: siteAddress(raw.length === 43 ? raw.slice(18) : raw), sub }
}
function transfer(p, dated) {
  const book = dated ? p.SADEBK : p.DBOOK,
    page = dated ? p.SADEPG : p.DPAGE
  const price = dated ? p.SAPRIC : p.SALE_PRICE
  const legal = (dated ? p.SALOCA : p.DESCRIPTIO)?.trim() || null
  let date = null
  if (dated) {
    if (!Number.isSafeInteger(p.SALEDATE) || p.SALEDATE % 86400000 || p.SALEDATE <= 0)
      throw Error('Invalid sale date')
    date = new Date(p.SALEDATE).toISOString().slice(0, 10)
    if (+date.slice(0, 4) !== p.SALEYEAR) throw Error('Conflicting sale year')
  }
  if (dated && !Number.isSafeInteger(page) && page !== null) throw Error('Invalid page')
  if (price != null && (!Number.isFinite(price) || price < 0)) throw Error('Invalid sale price')
  const deed =
    typeof book === 'string' &&
    /^ *0*[1-9]\d* *$/.test(book) &&
    /^ *0*[1-9]\d* *$/.test(String(page))
      ? { book: book.trim(), page: String(page).trim() }
      : null
  const multiple =
    /\b(?:TRS|LTS|TRACTS|LOTS|PARCELS|PACKAGE|MULTI|MULTIPLE|COMBINED|BULK|GROUP SALE)\b|\w\s*[+&]\s*\w/i.test(
      legal || '',
    )
  let check = null
  if (deed && price > 0 && !multiple) {
    check = dated
      ? "SADEBK='" + book + "' AND SADEPG=" + page
      : "DBOOK='" + book + "' AND DPAGE='" + page + "'"
  }
  return { deed, date, price, legal, check }
}
function unique(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Unverified deed scope')
  return data.count === 1
}
async function records(id, get) {
  // Use the dated sales table first. An empty table can still have a
  // last-price-only entry in this same service's Parcels table.
  const datedRows = features(await get(0, query(byParcel(id)), 'sales'), id)
  const dated = datedRows.length > 0
  const list = dated ? datedRows : features(await get(36, query(byParcel(id)), 'parcel'), id)
  if (
    !dated &&
    (list.length !== 1 || list[0].attributes.ACPASS_LOOKUP !== id.padStart(11, '0') + '00000')
  )
    throw Error('Missing or conflicting parcel sale')
  const site = physical(list[0].attributes)
  const seen = new Set(),
    rows = []
  for (const { attributes: p } of list) {
    if (JSON.stringify(physical(p)) !== JSON.stringify(site))
      throw Error('Conflicting sales addresses')
    const row = transfer(p, dated)
    const key = JSON.stringify(row.deed || [row.date, p.OBJECTID_1])
    if (seen.has(key)) throw Error('Duplicate or conflicting sale')
    seen.add(key)
    rows.push(row)
  }
  rows.sort((a, b) => b.date?.localeCompare(a.date) || 0)
  for (const [i, row] of rows.entries()) {
    if (row.check && unique(await get(dated ? 0 : 36, total(row.check), 'scope-' + i)))
      row.allocated = true
    if (!row.allocated && !row.date) throw Error('No dated transfer or attributable price')
  }
  return { site, rows, src: dated ? 'sales' : 'parcel' }
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    !validId(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only parcel_id (Anderson TMS)')
  const id = input.parcel_id
  async function get(layer, multiValueQueryString, name) {
    const response = await tools.http.request({
      url: base + layer + '/query',
      method: 'GET',
      multiValueQueryString,
    })
    if (response.status !== 200) throw Error('Anderson GIS HTTP ' + response.status)
    const data = response.json()
    await tools.capture.save(name, response)
    return data
  }
  await records(id, get)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })()
}

// A single portal lookup per selector. Identical read requests share a response
// only within this fetch. Include the full query, headers and body in the key.
export async function fetch(context) {
  const cache = new Map()
  const evidence = []
  const http = {}
  for (const method of ['get', 'request']) {
    http[method] = async (...args) => {
      const key = JSON.stringify([method, args])
      if (!cache.has(key)) cache.set(key, context.tools.http[method](...args))
      return cache.get(key)
    }
  }
  for (const [section, read] of Object.entries(reports)) {
    const names = new Set()
    const capture = {
      async save(name, response) {
        if (names.has(name)) throw Error('DUPLICATE_CAPTURE')
        names.add(name)
        const existing = evidence.find(e => e.response === response && e.name === name)
        if (existing) existing.sections += section
        else evidence.push({ sections: section, name, response })
      }
    }
    await read({ ...context, tools: { ...context.tools, http, capture } })
    if (!names.size) throw Error('EMPTY_REPORT')
  }
  for (const { sections, name, response } of evidence) {
    await context.tools.capture.save(sections + '-' + name, response)
  }
}
