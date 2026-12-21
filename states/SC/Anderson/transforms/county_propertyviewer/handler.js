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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    if (+date.slice(0, 4) !== p.SALEYEAR) throw invalidSourceRecord;
  }
  if (dated && !Number.isSafeInteger(page) && page !== null) throw Error('Invalid page')
  if (price != null && (!Number.isFinite(price) || price < 0)) throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const site = physical(p),
    sale = transfer(p, false)
  if (sale.check && unique(await get(36, total(sale.check), 'scope'))) sale.allocated = true
  return { geometry, p, site, sale }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const id = /^TMS='(\d+)'$/.exec(caps[0]?.request?.multiValueQueryString?.where?.[0])?.[1]
  if (
    !validId(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  let seq = 0
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++seq, type, from, to })
  const used = new Set()
  const source = (name) => 'source_http_request_' + name.replace('-', '_')
  async function get(layer, query, name) {
    const req = caps.find((c) => c.name === name)?.request
    const q = req?.multiValueQueryString
    if (
      !q ||
      used.has(name) ||
      req.method !== 'GET' ||
      req.url !== base + layer + '/query' ||
      Object.keys(q).length !== Object.keys(query).length ||
      Object.keys(query).some((k) => JSON.stringify(q[k]) !== JSON.stringify(query[k]))
    )
      throw Error('Invalid Anderson capture ' + name)
    used.add(name)
    await writeJson(source(name), req)
    await link(
      'source_http_request_has_source_document',
      source(name),
      input.capture_documents[name],
    )
    return JSON.parse(await readCapture(name))
  }
  const result = await records(id, get)
  if (used.size !== caps.length) throw Error('Unexpected evidence')
  const src = result.src || 'parcel'
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, source(src))
  }
  // The GIS descriptions are abbreviated lot references, not legal descriptions.
  const legal = (result.sale || result.rows[0]).legal
  const property = {
    property_type: 'LandParcel',
    parcel_identifier: id,
    property_legal_description_text: null,
  }
  if (result.site.sub) property.subdivision = result.site.sub
  await emit('property', property)
  await emit('normalized_address', result.site.address)
  await link('property_has_address', 'property', 'normalized_address')
  const lot = /\b(?:LT|LOT) +([A-Z0-9-]+)\b/i.exec(legal)?.[1] || null
  const block = /\b(?:BLK|BLOCK) +([A-Z0-9-]+)\b/i.exec(legal)?.[1] || null
  await emit('location', { township: null, section: null, range: null, block, lot })
  await link('property_has_location', 'property', 'location')
  const { sale, geometry, p } = result
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = geometry?.rings
  if (!rings?.length) throw invalidSourceRecord;
  if (rings.length === 1) {
    const ring = rings[0]
    if (
      ring.length < 4 ||
      ring.some(([x, y]) => !(x > -83.3 && x < -82 && y > 34 && y < 35)) ||
      ring[0][0] !== ring.at(-1)[0] ||
      ring[0][1] !== ring.at(-1)[1]
    )
      throw invalidSourceRecord;
    await emit('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = Number(/(?:^| )((?:\d+)?\.?\d+) AC(?:RES?)?$/i.exec(legal)?.[1])
  if (acres > 0) {
    const sqft = acres * 43560
    if (!(p['SHAPE.STArea()'] > sqft / 2 && p['SHAPE.STArea()'] < sqft * 2))
      throw Error('Conflicting stated and mapped acres')
    await emit('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(sqft),
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  // A new or reconfigured parcel can inherit an earlier consideration.
  // A unique current map entry does not establish allocation in that case.
  const split =
    p.PARENT &&
    p.PARENT !== '0' &&
    /\b(?:NEW PR|NEW PARCEL|REPLAT|SPLIT|REMAINDER|PORTION)\b/i.test(legal || '')
  if (sale.allocated && !split) {
    await emit('sales_history', {
      ownership_transfer_date: null,
      purchase_price_amount: sale.price,
    })
    await link('sales_history_has_source_http_request', 'sales_history', source('scope'))
    await link('property_has_sales_history', 'property', 'sales_history')
    await emit('deed', sale.deed)
    await link('sales_history_has_deed', 'sales_history', 'deed')
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
