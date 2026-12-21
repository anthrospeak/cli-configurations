const url = 'https://www.lex-co.com/PropSearchAPI/sales'
const validId = (id) =>
  typeof id === 'string' && /^\d{6}-\d{2}-\d{3}$/.test(id) && id !== '000000-00-000'
function sales(rows, id) {
  if (!Array.isArray(rows) || !rows.length || rows.some((r) => r.tms?.trim() !== id.replace(/-/g, '')))
    throw invalidSourceRecord;
  return rows
}

const clean = (x) => (x ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const placeholder =
  /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE|KNOWN|FOUND)|NONE|NULL|TBD|VACANT|NO (?:NAME|ADDRESS|SITUS)|NA|N\/A|TBA|UNDETERMINED|UNNAMED|MISSING|NO PROPERTY ADDRESS|NO STREET|UNDISCLOSED|REDACTED|WITHHELD|RESTRICTED|MULTIPLE|PENDING|VARIOUS)\b/
function site(row) {
  const text = clean(row.propertyAddress)
  const unit = text.match(/\s+(?:(?:UNIT|APT|SUITE|STE)\s+#?|#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/)
  const words = (unit ? text.slice(0, unit.index) : text).split(' ')
  const num = words.shift()
  const dir = /^(?:N|E|S|W|NE|SE|NW|SW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const types = {
    STREET: 'St',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    CIRCLE: 'Cir',
    LANE: 'Ln',
    AVENUE: 'Ave',
    COURT: 'Ct',
    BOULEVARD: 'Blvd',
    PLACE: 'Pl',
    TRAIL: 'Trl',
    HIGHWAY: 'Hwy',
    WAY: 'Way',
    RUN: 'Run',
    RIDGE: 'Rdg',
    TRACE: 'Trce',
    PATH: 'Path',
    PARKWAY: 'Pkwy',
    LOOP: 'Loop',
    COVE: 'Cv',
    POINT: 'Pt',
    PARK: 'Park',
    SQUARE: 'Sq',
    TERRACE: 'Ter',
    CROSSING: 'Xing',
    EXTENSION: 'Ext',
    PASS: 'Pass',
    WALK: 'Walk',
    GARDENS: 'Gdns',
    HILL: 'Hl',
    HILLS: 'Hls',
    BEND: 'Bnd',
    LANDING: 'Lndg',
  }
  const type = types[words.at(-1)] || Object.values(types).find((t) => t.toUpperCase() === words.at(-1))
  if (type) words.pop()
  const street = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(num) ||
    !/^[A-Z0-9][A-Z0-9 '\-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    placeholder.test(text) ||
    /^\d+ /.test(street) ||
    /\b(?:APT|UNIT|STE|SUITE|BLDG|LOT|PO BOX|P O BOX|RR|NW|NE|SW|SE|N|E|S|W)\b/.test(street) ||
    /^0+$/.test(unit?.[1]) ||
    (!unit && /CONDOMINIUM/.test(clean(row.landUseDesc)))
  )
    throw invalidSourceRecord;
  // Only the street is printed by the Lexington County SC sales search.
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Lexington',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: num,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: type || null,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const req = caps[0]?.request
  const q = req?.multiValueQueryString
  const taxMap = q?.taxMap?.[0]
  const id = taxMap?.replace(/^(\d{6})(\d{2})(\d{3})$/, '$1-$2-$3')
  if (
    caps.length !== 1 ||
    caps[0].name !== 'sales' ||
    req?.url !== url ||
    req.method !== 'GET' ||
    !validId(id) ||
    !/^\d{11}$/.test(taxMap) ||
    q.taxMap.length !== 1 ||
    Object.keys(q).length !== 1 ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (k) => k != null && k !== id,
    )
  )
    throw invalidSourceRecord;
  const rows = sales(JSON.parse(await readCapture('sales')), id)
  const address = site(rows[0])
  const transfers = rows
    .map((row) => {
      if (JSON.stringify(site(row)) !== JSON.stringify(address))
        throw invalidSourceRecord;
      const m = row.saleDate?.match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
      if (!m) throw Error('Missing transfer date')
      const date = [m[3], m[1], m[2]].join('-')
      if (
        date < '1700-01-01' ||
        date > '2999-12-31' ||
        ['1899-12-30', '1900-01-01', '1970-01-01'].includes(date) ||
        new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date
      )
        throw invalidSourceRecord;
      const sale = { ownership_transfer_date: date }
      if (row.price != null && (!Number.isFinite(row.price) || row.price < 0))
        throw invalidSourceRecord;
      const multiple =
        /\b(?:MULTI(?:PLE)?[- ]?(?:PARCELS?|LOTS?|TMS)|BULK|PACKAGE|COMBINED|GROUP SALE|PART OF SALE|\d+ PARCELS)\b/i
      if (row.price > 0 && !multiple.test(Object.values(row).join(' ')))
        sale.purchase_price_amount = row.price
      return sale
    })
    .sort((a, b) => b.ownership_transfer_date.localeCompare(a.ownership_transfer_date))
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.sales,
  )
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const use = clean(rows[0].landUseDesc)
  if (rows.every((r) => clean(r.landUseDesc) === use)) {
    if (/\bRESIDENTIAL\b/.test(use)) property.property_usage_type = 'Residential'
    else if (/\bCOMMERCIAL\b/.test(use)) property.property_usage_type = 'Commercial'
    else if (/\bINDUSTRIAL\b/.test(use)) property.property_usage_type = 'Industrial'
    if (/\bIMPROVED\b/.test(use)) property.build_status = 'Improved'
  }
  if (Number.isInteger(rows[0].sfla) && rows[0].sfla >= 10 && rows.every((r) => r.sfla === rows[0].sfla))
    property.livable_floor_area = String(rows[0].sfla)
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', { lot: null, block: null, township: null, range: null, section: null })
  await link('property_has_location', 'property', 'location')
  await emit('file', { name: 'Lexington County sales ' + id, original_url: url + '?taxMap=' + taxMap })
  await link('property_has_file', 'property', 'file')
  // Both primary relationships are singletons. Source-link every historical row.
  for (const [i, sale] of transfers.entries()) {
    const key = 'sales_history_' + (i + 1)
    await emit('sales_history', sale, key)
    if (!i) {
      await link('property_has_sales_history', 'property', key)
      await link('sales_history_has_file', key, 'file')
    }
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
