const endpoint =
  'https://map.stclairco.com/arcgis/rest/services/PublicParcelViewerStPln/MapServer/57/query'
const identifier = /^(?!0{16})\d{16}(?:AB)?$/
function query(id) {
  return {
    where: ["PARCELID='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'], outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  const feature = data.features?.[0],
    r = feature?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    r?.PARCELID !== id ||
    typeof r.PARCEL_SI !== 'string' ||
    r.PARCEL_SI.trim() !== id.slice(16) ||
    !Number.isSafeInteger(r.PPIN) ||
    r.PPIN <= 0
  )
    throw invalidSourceRecord;
  if (typeof r.STREET_ADD !== 'string' || !/^[1-9]\d*[A-Z]?\s+\S/i.test(r.STREET_ADD.trim()))
    throw Error('Missing numbered property street')
  return feature
}

const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const optional = (v) =>
  /^(?:|0+|UNKNOWN|UNASSIGNED|N\/?A|NONE|NULL|TBD|[-.]+)$/i.test(clean(v)) ? null : clean(v)
const missing =
  /\b(?:UNKNOWN|UNK|NONE|NULL|MISSING|UNASSIGNED|UNNUMBERED|UNDETERMINED|PLACEHOLDER|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|PENDING|NO (?:ADDRESS|STREET|NUMBER|NAME|SITUS)|UNNAMED|TBD|TBA|VACANT|UNADDRESSED|N\/?A|BOX|TEST|INVALID|MULTIPLE|VARIOUS|UNAVAILABLE|UNDEFINED)\b/
function address(value) {
  const line = clean(value)
    .toUpperCase()
    .replace(/\.(?=\s|$)/g, '')
  const m =
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#|UNIT |APT |SUITE |STE |LOT |TRLR |BLDG )\s*#?([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(
      line,
    )
  if (!m || missing.test(line) || /^(?:0+|NA|NIL)$/.test(m[3]))
    throw Error('Invalid street or unit')
  const parts = m[2].split(' ')
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const full = {
    AVENUE: 'AVE',
    STREET: 'ST',
    BOULEVARD: 'BLVD',
    HIGHWAY: 'HWY',
    ROAD: 'RD',
    LANE: 'LN',
    DRIVE: 'DR',
    COURT: 'CT',
    CIRCLE: 'CIR',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    TRAIL: 'TRL',
    COVE: 'CV',
    RIDGE: 'RDG',
    TRACE: 'TRCE',
    CROSSING: 'XING',
    POINT: 'PT',
    HOLLOW: 'HOLW',
    MOUNTAIN: 'MTN',
    CREEK: 'CRK',
  }
  const last = parts.at(-1)
  const suffix =
    'Ave Rd St Ln Dr Ct Cir Blvd Pl Pkwy Ter Trl Hwy Vlg Way Cv Loop Path Pass Run Trce Xing Sq Pt Aly Row Walk Rdg Grv Bnd Gln Hts Pike Vw Park Plz Mtn Lk Crk Holw Hl Ests Lndg Bch Trak Hls'
      .split(' ')
      .find((x) => x.toUpperCase() === (full[last] || last))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG|TRLR|AND|OR|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    (!suffix &&
      !/^(?:(?:STATE|COUNTY|CO|US|AL) )?(?:HWY|ROAD|RD|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (suffix && /\b(?:RD|ST|DR|LN|AVE|BLVD|CT|CIR|WAY|ROAD|DRIVE|STREET) \d+ /.test(name + ' '))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: null,
    state_code: 'AL',
    county_name: 'St. Clair',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function transfer(r) {
  const { SALE_DATE: date, SALE_PRICE: price } = r
  if (
    date != null &&
    (!Number.isSafeInteger(date) ||
      date % 86400000 ||
      date <= Date.UTC(1900, 0, 1) ||
      date === 0 ||
      date > Date.now())
  )
    throw invalidSourceRecord;
  if (price != null && (!Number.isFinite(price) || price < 0)) throw invalidSourceRecord;
  const sale = {
    ownership_transfer_date: date == null ? null : new Date(date).toISOString().slice(0, 10),
  }
  // PPINS lists child parcels. No allocation of a combined price is published.
  if (
    price > 0 &&
    typeof r.PPINS === 'string' &&
    !clean(r.PPINS) &&
    !/\b(?:MULTI(?:PLE)?|BULK|ASSEMBLAGE|PACKAGE|PARCELS|COMBINED|AGGREGATE)\b/i.test(
      [r.Comment, r.Misc, r.RecordType].join(' '),
    )
  )
    sale.purchase_price_amount = price
  return sale.ownership_transfer_date || sale.purchase_price_amount ? sale : null
}
async function read({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  const id = /^PARCELID='(\d{16}(?:AB)?)'$/.exec(q?.where?.[0])?.[1]
  if (
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    !input.capture_documents?.parcel ||
    req?.method !== 'GET' ||
    req.url !== endpoint ||
    !identifier.test(id) ||
    Object.keys(q).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const { attributes: r, geometry } = parcel(data, id)
  const site = address(r.STREET_ADD)
  const subdivision = optional(r.SUBDIVIS_1)
  if (/\b(?:CONDO|CONDOMINIUM)S?\b/i.test(subdivision) && !site.unit_identifier)
    throw invalidSourceRecord;
  const built = r.IMP_YEAR_B
  if (
    built != null &&
    built !== 0 &&
    (!Number.isInteger(built) || built < 1700 || built > new Date().getUTCFullYear())
  )
    throw invalidSourceRecord;
  const sale = transfer(r)
  const book = optional(r.LAST_DEED_),
    page = optional(r.LAST_DEED1)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  async function emit(type, fields, key = type) {
    await writeJson(key, fields)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  async function put(type, fields) {
    await emit(type, fields)
    await link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      type,
    )
  }
  await emit('property', {
    parcel_identifier: r.PARCELID,
    property_type: 'LandParcel',
    property_legal_description_text: null,
    subdivision: subdivision || undefined,
    property_structure_built_year: built || undefined,
  })
  await put('normalized_address', site)
  const block = optional(r.SUBDIVIS_2),
    lot = optional(r.SUBDIVIS_3)
  // Alabama DOR's 16-digit locator-area-section format. A tax map block
  // is distinct from a subdivision block. The locator is not a PLSS township.
  const section = r.PARCELID.slice(4, 6)
  if (!/^(?:0[1-9]|[12][0-9]|3[0-6])$/.test(section)) throw Error('Invalid survey section')
  await put('location', { lot, block, section, township: null, range: null })
  if (sale) await put('sales_history', sale)
  return { r, geometry, data, book, page, sale, link, emit, put }
}

async function mapPreparedRecord(ctx) {
  const { r, sale, book, page, put, link } = await read(ctx)
  if (!sale) throw noPublishedTransfer;
  // Sales History supports a file reference but has no deed relationship.
  const ref = (book ? ' book ' + book : '') + (page ? ' page ' + page : '')
  const original_url =
    endpoint +
    '?where=PARCELID%3D%27' +
    r.PARCELID +
    '%27&outFields=%2A&returnGeometry=true&outSR=4326&f=json'
  await put('file', {
    name: 'St. Clair County parcel ' + r.PARCELID + (ref ? ' last deed' + ref : ''),
    original_url,
  })
  await link('sales_history_has_file', 'sales_history', 'file')
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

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
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
