const url =
  'https://services.arcgis.com/ehmkfEMN55hUsomR/arcgis/rest/services/Parcel_PUBLIC/FeatureServer/0/query'
const validId = (id) =>
  typeof id === 'string' &&
  /^(?!000-00-00-000)\d{3}-\d{2}-\d{2}-\d{3}\.\d{3}$/.test(id)
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    throw invalidSourceRecord;
  const feature = data.features[0]
  const p = feature.attributes
  const digits = id.replace(/\D/g, '')
  if (
    p.FULL_TMS !== id ||
    p.FULL_PARCE !== id ||
    p.PARCELNO !== digits ||
    p.TMS13 !== digits ||
    p.TMS_DEC !== id.replace(/-/g, '') ||
    p.TMS !== id.slice(0, -4) ||
    p.TMSSUB !== id.slice(-4)
  )
    throw invalidSourceRecord;
  return feature
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /\b(?:NA|NONE|NULL|UNKNOWN|UNK|TBD|TBA|UNASSIGNED|UNAVAILABLE|NOT AVAILABLE|NO ADDRESS|NO SITUS|NOT ASSIGNED|VACANT|UNNAMED|MULTIPLE|VARIOUS|PO BOX|LOT|TRACT)\b/
const suffixes =
  'Rd St Ave Blvd Cir Dr Pkwy Ln Way Pl Ter Ct Pt Trl Loop Trce Run Path Aly Cv Xing Sq Ext Hts Rdg Bnd Row Grv Mnr Crk Gln Walk Pike Park Hwy'.split(
    ' ',
  )
function street(raw) {
  const line = clean(raw).replace(/\.(?= |$)/g, '')
  const m =
    /^([1-9]\d{0,6}[A-Z]?) (.+?)(?:,? (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (!m || missing.test(line) || /^(?:0+|NA|NONE|UNK)$/.test(m[3]))
    throw Error('Missing or placeholder situs')
  const parts = m[2].split(' ')
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const pre =
    parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const name = parts.join(' ')
  const highway = /^(?:(?:SC|US) )?HWY \d+[A-Z]?$/.test(name)
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:AND|OR|APT|UNIT|STE|SUITE|BOX)\b/.test(name) ||
    (!highway && (!suffix || /\b\d+[A-Z]?\b/.test(name)))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Dorchester',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix ?? null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] ?? null,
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
  const id = /^FULL_TMS='([^']+)'$/.exec(where?.[0])?.[1]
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
  const address = street(p.PROPERTY_L)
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
  if (clean(p.ZONINGCODE)) property.zoning = clean(p.ZONINGCODE)
  if (clean(p.SUBDIVISIO)) property.subdivision = clean(p.SUBDIVISIO)
  await emit('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  if (
    centroid &&
    !(
      centroid.x > -82 &&
      centroid.x < -79 &&
      centroid.y > 32 &&
      centroid.y < 34
    )
  )
    throw Error('Invalid parcel centroid')
  await emit('location', {
    township: null,
    range: null,
    section: null,
    block: clean(p.SUB_INFO).match(/\bBLK ([A-Z0-9-]+)\b/)?.[1] ?? null,
    lot: clean(p.LOT) || null,
    latitude: centroid?.y ?? null,
    longitude: centroid?.x ?? null,
  })
  await link('property_has_location', 'property', 'location')
  const sale = {}
  if (p.SALE_DATE != null) {
    if (!Number.isSafeInteger(p.SALE_DATE) || p.SALE_DATE === 0)
      throw Error('Invalid sale date')
    const day = new Date(p.SALE_DATE).toISOString().slice(0, 10)
    if (
      day <= '1900-01-01' ||
      day === '9999-12-31' ||
      (p.RECORDING_ > 0 && p.SALE_DATE > p.RECORDING_)
    )
      throw Error('Invalid transfer chronology')
    sale.ownership_transfer_date = day
    const multi =
      /\b(?:MULTI(?:PLE)?[- ]?(?:PARCELS?|LOTS?|TMS)|BULK|COMBINED|INCLUDES? OTHER|ET AL PARCELS|PACKAGE|GROUP SALE|PART OF SALE|\d+ PARCELS)\b/.test(
        clean([p.OTHER, p.SUB_INFO, p.DEED].join(' ')),
      )
    if (p.SALE_PRICE != null && !multi) {
      if (!Number.isFinite(p.SALE_PRICE) || p.SALE_PRICE < 0)
        throw Error('Invalid sale price')
      sale.purchase_price_amount = p.SALE_PRICE
    }
    await emit('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
  }
  if (!sale.ownership_transfer_date) throw invalidSourceRecord;
  await emit('file', {
    name: 'Dorchester County parcel transfer ' + id,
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
