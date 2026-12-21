const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{7}$/
const missing =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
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
    throw invalidSourceRecord;
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) && !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Chatham',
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

const endpoint =
  'https://gisservices.chathamcountync.gov/opendataagol/rest/services/Cadastral/Chatham_PropertySales/MapServer/0/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) || !data.features.length)
    throw invalidSourceRecord;
  const rows = data.features.map((f) => f.attributes)
  const p = rows[0]
  const site = street(p.physical_street_address, p.community_name)
  const seen = new Set()
  for (const r of rows) {
    if (
      !parcelPattern.test(id) ||
      r.parcel_number !== id ||
      r.parcel_number_short !== String(Number(id)) ||
      !Number.isInteger(r.OBJECTID) ||
      seen.has(r.OBJECTID)
    )
      throw invalidSourceRecord;
    seen.add(r.OBJECTID)
    for (const field of [
      'physical_street_address',
      'community_name',
      'parcel_year',
      'alternate_parcel_number',
      'legal_desc1',
      'zoning',
      'township_name',
      'jan1_total_ASV',
      'gross_current_acres',
    ]) {
      if (clean(r[field]) !== clean(p[field])) throw Error('Conflicting ' + field)
    }
    if (clean(r.site_address) && clean(r.site_address) !== clean(p.physical_street_address))
      throw Error('Improvement site or unit mismatch')
  }
  history(rows)
  return { rows, p, site }
}

function history(rows) {
  const events = []
  for (const r of rows) {
    if (
      (r.status != null && r.status !== 'A') ||
      r.deleted_date != null ||
      /^(SPLIT|MERGE|COMBINE|PLAT)$/.test(clean(r.sale_type_desc))
    )
      continue
    if (
      !Number.isSafeInteger(r.date_of_sale) ||
      r.date_of_sale <= Date.UTC(1900, 0, 1) ||
      r.date_of_sale === 0 ||
      r.date_of_sale >= Date.UTC(2100, 0, 1)
    )
      throw invalidSourceRecord;
    const entry = { ownership_transfer_date: new Date(r.date_of_sale).toISOString().slice(0, 10) }
    // Invalid study sales can repeat a single deed's gross consideration across
    // several lots. Keep the transfer but do not apportion those amounts.
    if (
      r.valid_sale_flag === 'Y' &&
      Number.isFinite(r.gross_selling_price) &&
      r.gross_selling_price > 0 &&
      r.net_selling_price === r.gross_selling_price &&
      !r.reason &&
      !r.adjustment &&
      !r.personal_property &&
      r.book &&
      r.page &&
      rows.filter((x) => x.book === r.book && x.page === r.page).length === 1 &&
      !/\b(?:MULTI|MULTIPLE|PARTIAL|COMBINED|LOTS|PARCELS|TRACTS|BULK|PACKAGE)\b/.test(
        clean([r.notes, r.sale_type_desc, r.legal_desc1].join(' ')),
      )
    )
      entry.purchase_price_amount = r.gross_selling_price
    events.push(entry)
  }
  if (!events.length) throw Error('No active dated transfers')
  return events.sort(
    (a, b) =>
      b.ownership_transfer_date.localeCompare(a.ownership_transfer_date) ||
      Number(b.purchase_price_amount != null) - Number(a.purchase_price_amount != null),
  )
}
function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source
    if (!used.has(source)) {
      const cap = caps.find((c) => c.name === source)
      if (!cap) throw Error('Missing ' + source)
      await writeJson(req, cap.request)
      used.add(source)
    }
    await link(type + '_has_source_http_request', key, req)
  }
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  function verify(id) {
    if (
      !parcelPattern.test(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some((x) => x != null && x !== id)
    )
      throw invalidSourceRecord;
  }
  function finish() {
    if (used.size !== caps.length) throw Error('Unexpected or repeated source')
  }
  return { caps, link, put, cite, verify, finish }
}
async function mapPreparedRecord(helpers) {
  const { caps, put, link, verify, finish } = context(helpers)
  const request = caps[0]?.request,
    q = request?.multiValueQueryString
  const id = /^parcel_number='(\d{7})'$/.exec(q?.where?.[0])?.[1]
  if (
    !id ||
    q.where.length !== 1 ||
    request.url !== endpoint ||
    request.method !== 'GET' ||
    q.outFields?.[0] !== '*' ||
    caps[0].name !== 'parcel'
  )
    throw invalidSourceRecord;
  verify(id)
  const data = JSON.parse(await helpers.readCapture('parcel'))
  const { p, rows, site } = parcel(data, id)
  const property = {
    parcel_identifier: id,
    property_type: p.jan1_bldg_ASV > 0 ? 'Building' : 'LandParcel',
    property_legal_description_text: clean(p.legal_desc1) || null,
  }
  if (p.jan1_bldg_ASV > 0) property.build_status = 'Improved'
  if (clean(p.zoning)) property.zoning = clean(p.zoning)

  await put('property', property)
  await put('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const legal = clean(p.legal_desc1)
  const location = {
    lot: /^LOT ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    block: /\bBL(?:OCK|K) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    section: null,
    range: null,
    township: clean(p.township_name) || null,
  }
  await put('location', location)
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Chatham County GIS ' + id,
    original_url:
      endpoint +
      '?where=' +
      encodeURIComponent(q.where[0]).replace(/'/g, '%27') +
      '&outFields=%2A&returnGeometry=false&f=json',
  })
  await link('property_has_file', 'property', 'file')

  for (const [i, entry] of history(rows).entries()) {
    const key = await put('sales_history', entry, 'parcel', 'sales_history_' + (i + 1))
    if (!i) {
      await link('property_has_sales_history', 'property', key)
      await link('sales_history_has_file', key, 'file')
    }
  }

  finish()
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
