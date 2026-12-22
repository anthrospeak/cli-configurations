const layer =
  'https://services8.arcgis.com/hkhKI6Qq7rjvBjZU/arcgis/rest/services/CountyMap_gdb/FeatureServer/4/query'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const valid = (id) => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id)
const where = (id) => 'lrsn=' + id
function parcel(data, id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (
    !Number.isSafeInteger(p?.lrsn) ||
    String(p.lrsn) !== id ||
    p.county !== '094' ||
    p.COUNTYID !== '094' ||
    !/^\d{3}[A-Z ] [A-Z ] \d{5}$/.test(p.GISLINK) ||
    !p.parcel_id?.startsWith(p.GISLINK) ||
    p.Name !== p.parcel_id ||
    !/^[ A-Z]\d{5}\d{3}[A-Z]?$/.test(p.parcel_id.slice(12)) ||
    p.parcel_id.slice(18) !== p.GISLINK.slice(0, 4).trim()
  )
    throw invalidSourceRecord;
  const site = /^([1-9]\d*[A-Z]?) (.+)$/.exec(clean(p.SITUS))
  if (
    !site ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|NO ADDRESS|NOT ASSIGNED|NONE|NULL|N\/A|NA|TBD|UNNAMED|PENDING|VACANT|TEST|MULTIPLE PARCELS|VARIOUS ADDRESSES|UNAVAILABLE|WITHHELD|REDACTED|INVALID|LOT|BOX|BLDG)\b/.test(
      site[2],
    ) ||
    /(?:#|UNIT |STE |APT |SUITE )\s*(?:0+|UNKNOWN|NONE|UNK|TBD|NULL|NA)$/.test(site[2])
  )
    throw invalidSourceRecord;
  if (p.parcel_id[12] === 'C' && !/ (?:# ?|UNIT |STE |APT |SUITE )[A-Z0-9-]+$/.test(site[2]))
    throw invalidSourceRecord;
  return { p, number: site[1], road: site[2] }
}

const suffix = {
  DRIVE: 'Dr',
  DR: 'Dr',
  ROAD: 'Rd',
  RD: 'Rd',
  WAY: 'Way',
  STREET: 'St',
  ST: 'St',
  LANE: 'Ln',
  LN: 'Ln',
  COURT: 'Ct',
  CT: 'Ct',
  AVENUE: 'Ave',
  AVE: 'Ave',
  AV: 'Ave',
  BOULEVARD: 'Blvd',
  BLVD: 'Blvd',
  CIRCLE: 'Cir',
  CIR: 'Cir',
  COVE: 'Cv',
  CV: 'Cv',
  HIGHWAY: 'Hwy',
  HWY: 'Hwy',
  PIKE: 'Pike',
  PARKWAY: 'Pkwy',
  PKWY: 'Pkwy',
  TRAIL: 'Trl',
  TRL: 'Trl',
  TERRACE: 'Ter',
  TER: 'Ter',
  PLACE: 'Pl',
  PL: 'Pl',
  PASS: 'Pass',
  LOOP: 'Loop',
  POINT: 'Pt',
  PT: 'Pt',
  TRACE: 'Trce',
  TRCE: 'Trce',
  RUN: 'Run',
  RIDGE: 'Rdg',
  RDG: 'Rdg',
  PATH: 'Path',
  BEND: 'Bnd',
  WALK: 'Walk',
  SQUARE: 'Sq',
  SQ: 'Sq',
  PLZ: 'Plz',
  ROW: 'Row',
  VW: 'Vw',
  BND: 'Bnd',
  GLN: 'Gln',
  FALLS: 'Fls',
  HILL: 'Hl',
  HL: 'Hl',
  GRN: 'Grn',
  CROSSING: 'Xing',
  XING: 'Xing',
}
const dirs = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  N: 'N',
  S: 'S',
  E: 'E',
  W: 'W',
  NE: 'NE',
  SE: 'SE',
  NW: 'NW',
  SW: 'SW',
}
function address(number, street) {
  const unit = / (?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(street)
  if (
    /\b(?:UNKNOWN|NULL|UNASSIGNED|NONE|VACANT|TBD|NO ADDRESS|TEST|INVALID|UNNAMED|UNAVAILABLE|NOT ASSIGNED|UNK)\b/.test(
      street,
    )
  )
    throw invalidSourceRecord;
  const words = (unit ? street.slice(0, unit.index) : street).split(' ')
  const post = words.length > 2 && dirs[words.at(-1)] ? dirs[words.pop()] : null
  const type = suffix[words.pop()]
  const pre = words.length > 1 && dirs[words[0]] ? dirs[words.shift()] : null
  const name = words.join(' ')
  if (
    !type ||
    (!/[A-Z]/.test(name) && type !== 'Hwy') ||
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|BLDG|AND|OR|LOT|BOX|NONE|TBD|UNKNOWN|UNASSIGNED|NULL|VACANT|NO ADDRESS)\b/.test(
      name,
    ) ||
    (type !== 'Hwy' && /\b\d+\b/.test(name)) ||
    /^0+$/.test(unit?.[1]) ||
    (words.length > 1 && words.slice(0, -1).some((w) => suffix[w])) ||
    words.some((w) => /^(?:N|S|E|W|NW|NE|SE|SW)$/.test(w))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    country_code: 'US',
    state_code: 'TN',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
}

function owner(raw) {
  if (
    !raw ||
    /\b(?:ETAL|ET AL|ETUX|ET UX|ETVIR|ET VIR|ET|TRUST|TR|TRUSTEE|ESTATE|HEIRS|UNKNOWN|UNLISTED|REDACTED|CONFIDENTIAL|WITHHELD)\b/.test(
      raw,
    )
  )
    return
  if (/^(?:C\/O|ATTN|%|CARE OF) /.test(raw)) return
  if (/ (?:L\.?L\.?C\.?|LTD|CORP|INC|LP|LLP)\.?$/.test(raw))
    return ['company', { name: raw, sunbiz_document_number: null }]
  if (
    /\b(?:OF|AND|OR)\b/.test(raw) ||
    !/^[A-Z]+(?:[-'][A-Z]+)*(?: [A-Z]+(?:[-'][A-Z]+)*){1,3}$/.test(raw) ||
    /\b(?:COMPANY|BANK|CHURCH|HOMES|ENTERPRISES|HOLDINGS|CONSTRUCTION|PROPERTIES|INVESTMENTS|COUNTY|CITY|DEVELOPMENT|PARTNERSHIP|LLC|INC|ASSOCIATION|FOUNDATION|PARTNERS|AUTHORITY|FAMILY)\b/.test(
      raw,
    )
  )
    return
  const parts = raw.split(' ')
  const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[parts.at(-1)]
  if (suffix) parts.pop()
  if (parts.length < 2 || parts.length > 4 || parts[0].length < 2) return
  const title = (s) => s.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase())
  return [
    'person',
    {
      last_name: title(parts[0]),
      first_name: title(parts[1]),
      middle_name: parts[2] ? parts.slice(2).map(title).join(' ') : null,
      suffix_name: suffix || null,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
function mailing(p) {
  const raw = clean(p.OwnerAddre)
  const line = /^(\d+[A-Z]?) (.+)$/.exec(raw)
  const zip = /^(?!00000|99999)(\d{5})(?:-?(\d{4}))?$/.exec(clean(p.OwnerZip))
  if (
    !line ||
    !zip ||
    !/^[A-Z][A-Z '-]+$/.test(clean(p.OwnerCity)) ||
    !/^[A-Z]{2}$/.test(clean(p.OwnerState)) ||
    /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|TBD|VACANT)\b/.test(clean(p.OwnerCity)) ||
    !/^[1-9]/.test(line[1])
  )
    return
  try {
    return {
      ...address(line[1], line[2].replace(/\./g, '')),
      city_name: clean(p.OwnerCity),
      state_code: clean(p.OwnerState),
      postal_code: zip[1],
      plus_four_postal_code: zip[2] ?? null,
    }
  } catch {
    return
  }
}

function transfers(p) {
  const rows = []
  for (const [time, b, k, amount] of [
    [p.pxfer_date, p.deed_book, p.deed_page, p.considerat],
    [p.pxfer_da_1, p.deed_boo_1, p.deed_pag_1, p.consider_1],
  ]) {
    const book = clean(b),
      page = clean(k)
    if (time == null && !book && !page && !amount) continue
    if (
      (book && !/^[A-Z0-9-]+$/.test(book)) ||
      (page && !/^[A-Z0-9-]+$/.test(page)) ||
      !Number.isSafeInteger(time) ||
      time % 86400000 ||
      time < Date.UTC(1700, 0, 1) ||
      time > Date.now() ||
      [Date.UTC(1899, 11, 30), Date.UTC(1900, 0, 1), 0].includes(time) ||
      (amount != null && (!Number.isFinite(amount) || amount < 0))
    )
      throw invalidSourceRecord;
    const date = new Date(time).toISOString().slice(0, 10)
    const previous = rows.find((r) => book && page && r.book === book && r.page === page)
    if (previous) {
      if (previous.date !== date || previous.amount !== amount)
        throw invalidSourceRecord;
      continue
    }
    const sale = { ownership_transfer_date: date }
    // A zero consideration on a deed does not establish a sale price.
    if (amount > 0) sale.purchase_price_amount = amount
    rows.push({ date, book, page, amount, sale })
  }
  return rows.sort((a, b) => b.date.localeCompare(a.date))
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [c] = input.captures.captures
  const q = c?.request.multiValueQueryString
  const id = /^lrsn=(\d+)$/.exec(q?.where?.[0])?.[1]
  if (
    input.captures.captures.length !== 1 ||
    c.name !== 'parcel' ||
    !input.capture_documents?.parcel ||
    c.request.method !== 'GET' ||
    c.request.url !== layer ||
    !valid(id) ||
    q.where.length !== 1 ||
    q.outFields?.join() !== '*' ||
    q.outSR?.join() !== '4326' ||
    q.returnGeometry?.join() !== 'true' ||
    q.f?.join() !== 'json' ||
    Object.keys(q).length !== 5
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const { p, number, road } = parcel(data, id)
  const site = { ...address(number, road), county_name: 'Williamson' }
  // CITY is a tax authority code. OwnerCity and OwnerZip belong only to the mailing address.
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (p.imp_val > 0) property.build_status = 'Improved'
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', {
    name: 'Williamson County map parcel ' + id,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  const rows = transfers(p)
  await emit('location', { township: null, range: null, section: null, block: null, lot: null })
  await link('property_has_location', 'property', 'location')

  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  for (const [i, { sale, book, page }] of rows.entries()) {
    const key = 'sales_history_' + i
    await emit('sales_history', sale, key)
    await link('property_has_sales_history', 'property', key)
    if (book || page) {
      const deed = 'deed_' + i
      await emit('deed', { ...(book ? { book } : {}), ...(page ? { page } : {}) }, deed)
      await link('sales_history_has_deed', key, deed)
      await link('deed_has_file', deed, 'file')
    }
  }
  const rings = data.features[0].geometry?.rings
  if (rings?.length === 1) {
    const points = rings[0]
    if (
      data.spatialReference?.wkid !== 4326 ||
      points.length < 4 ||
      points.some(([x, y]) => !(x > -88 && x < -86 && y > 35 && y < 37)) ||
      points[0].join() !== points.at(-1).join()
    )
      throw Error('Invalid parcel boundary')
    await emit('geometry', { polygon: points.map(([longitude, latitude]) => ({ longitude, latitude })) })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  if (Number.isFinite(p.Calculated) && p.Calculated > 0) {
    await emit('lot', {
      lot_size_acre: p.Calculated,
      lot_type: p.Calculated > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_area_sqft: Math.round(p.Calculated * 43560) || null,
      lot_width_feet: null,
      lot_length_feet: null,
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
  const owners = [...new Set([clean(p.OwnerName1), clean(p.OwnerName2)])].map(owner).filter(Boolean)
  const mail = owners.length && mailing(p)
  if (mail) await emit('normalized_address', mail, 'normalized_address_mail')
  for (const [i, [type, value]] of owners.entries()) {
    const key = type + '_' + i
    await emit(type, value, key)
    await link(type + '_has_property', key, 'property')
    if (mail) await link(type + '_has_mailing_address', key, 'normalized_address_mail')
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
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
