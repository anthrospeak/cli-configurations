const url =
  'https://services3.arcgis.com/rJcpRneDUBgTeCT3/ArcGIS/rest/services/LC_Parcels/FeatureServer/0/query'

const validId = (id) =>
  typeof id === 'string' &&
  /^(?!0000-)\d{4}[A-Z]?-[A-Z0-9]{2}-\d{3}\.\d{2}$/.test(id)
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    throw invalidSourceRecord;
  const feature = data.features[0],
    p = feature.attributes
  if (p.PIN !== id || p.PIN2?.replace(/\s+/g, '') !== id.replace(/[-.]/g, ''))
    throw invalidSourceRecord;
  return feature
}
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
  const unit = line.match(/,? (?:APT|UNIT|STE|SUITE|#) *([A-Z0-9-]+)$/)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const street_post_directional_text = dir(parts.at(-1))
  if (street_post_directional_text) parts.pop()
  const street_suffix_type = suffix[parts.pop()]
  const street_pre_directional_text = parts.length > 1 ? dir(parts[0]) : null
  if (street_pre_directional_text) parts.shift()
  const street_name = parts.join(' ')
  if (
    parts
      .slice(0, -1)
      .some((word, i) => suffix[word] && /^\d/.test(parts[i + 1]))
  )
    throw Error('Multiple numbered streets')
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(street_number) ||
    !street_suffix_type ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    /\b(?:NA|UNKNOWN|UNK|TBD|NOT ASSIGNED|NO SITUS|VARIOUS|AND|OR|STE|SUITE|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:0+|NA|UNKNOWN|NONE|NULL|TBD)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Lancaster',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_pre_directional_text,
    street_post_directional_text,
    street_suffix_type,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const where = req?.multiValueQueryString?.where
  const id = /^PIN='([^']+)'$/.exec(where?.[0])?.[1]
  if (
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    where?.length !== 1 ||
    !validId(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (k) => k != null && k !== id,
    )
  )
    throw invalidSourceRecord;
  const {
    attributes: p,
    geometry,
    centroid,
  } = parcel(JSON.parse(await readCapture('parcel')), id)
  const address = siteAddress(p.PROP_LOCAT)
  let seq = 0
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + ++seq, type, from, to })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await emit('normalized_address', address)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  await emit('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  if (
    centroid &&
    !(
      centroid.x > -81.2 &&
      centroid.x < -80 &&
      centroid.y > 34 &&
      centroid.y < 35.2
    )
  )
    throw Error('Invalid parcel centroid')
  await emit('location', {
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
    latitude: centroid?.y ?? null,
    longitude: centroid?.x ?? null,
  })
  await link('property_has_location', 'property', 'location')

  const year = p.SALE_YEAR,
    month = p.SALE_MONTH,
    day = p.SALE_DAY
  const sale = { ownership_transfer_date: null }
  // The layer mixes four-digit and legacy two-digit years. Do not guess the century.
  if (
    ![year, month, day].every(Number.isInteger) ||
    year < 0 ||
    (year >= 100 && year < 1700) ||
    year > 2999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  )
    throw invalidSourceRecord;
  const date = [
    year < 100 ? 2000 + year : year,
    String(month).padStart(2, '0'),
    String(day).padStart(2, '0'),
  ].join('-')
  if (
    new Date(date).toISOString().slice(0, 10) !== date ||
    date === '1900-01-01' ||
    date === '1899-12-30'
  )
    throw invalidSourceRecord;
  if (year >= 1700) sale.ownership_transfer_date = date
  const price = p.SALE_PRICE?.trim()
  const multiple =
    /\b(?:MULTI(?:PLE)?[- ]?(?:PARCELS?|LOTS?)|BULK|PACKAGE|COMBINED|GROUP SALE|PART OF SALE|\d+ PARCELS)\b/.test(
      norm(p.O_NAME_CON),
    )
  if (price && !multiple) {
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(price))
      throw invalidSourceRecord;
    const n = Number(price.replace(/,/g, ''))
    if (n > 0) sale.purchase_price_amount = n
  }
  if (!sale.ownership_transfer_date && !sale.purchase_price_amount)
    throw invalidSourceRecord;
  await emit('sales_history', sale)
  await link('property_has_sales_history', 'property', 'sales_history')
  await emit('file', {
    name: 'Lancaster County parcel transfer ' + id,
    original_url: input.captures.sourceUrl.replace('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  await link('sales_history_has_file', 'sales_history', 'file')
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
