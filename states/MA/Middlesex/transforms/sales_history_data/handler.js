// City of Cambridge Assessing Department, annual property database extracts.
const url = 'https://data.cambridgema.gov/resource/eey2-rv59.json'
const clean = (s) =>
  s == null ? '' : String(s).trim().toUpperCase().replace(/\s+/g, ' ')
function query(id) {
  if (
    typeof id !== 'string' ||
    !/^\d+[A-Z]?-\d+[A-Z]?(?:-[A-Z0-9]+)*$/.test(id) ||
    !/[1-9]/.test(id)
  )
    throw invalidSourceRecord;
  return { map_lot: [id], $order: ['yearofassessment DESC'], $limit: ['101'] }
}
function unit(r) {
  const value = clean(r.unit)
  return value === 'NONE' ? '' : value
}
function records(rows, id) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 100)
    throw invalidSourceRecord;
  const latest = rows[0]
  let prior = Infinity
  for (const a of rows) {
    const year = Number(a.yearofassessment)
    if (
      a.map_lot !== id ||
      (clean(a.gisid) &&
        clean(a.gisid) !== 'NONE' &&
        clean(a.gisid) !== id &&
        !unit(a)) ||
      !/^[1-9]\d*$/.test(a.pid) ||
      a.pid !== latest.pid ||
      a.bldgnum !== '1' ||
      !Number.isSafeInteger(year) ||
      year < 2016 ||
      year >= prior ||
      year > 2100 ||
      !clean(a.address) ||
      clean(a.address) !== clean(latest.address) ||
      unit(a) !== unit(latest) ||
      (/^102/.test(a.stateclasscode) && !unit(a))
    )
      throw invalidSourceRecord;
    prior = year
  }
  return latest
}
// Each fiscal row repeats its last known sale. Reconcile references before deduplication.
function sales(rows) {
  const events = new Map()
  for (const a of rows) {
    if (
      !a.saledate ||
      /^(?:1899-12-3[01]|1900-01-01|1970-01-01)T/.test(a.saledate)
    )
      continue
    const d = a.saledate.slice(0, 10)
    if (
      !/^(18|19|20)\d\d-\d\d-\d\dT00:00:00(\.000)?$/.test(a.saledate) ||
      new Date(d).toISOString().slice(0, 10) !== d ||
      Number(d.slice(0, 4)) > Number(a.yearofassessment)
    )
      throw invalidSourceRecord;
    const m = /^(\d+)\s*\/\s*(\d+)$/.exec(clean(a.book_page))
    const ref =
      m && Number(m[1]) && Number(m[2]) ? { book: m[1], page: m[2] } : null
    const event = events.get(d) || { date: d, price: null, ref: null }
    if (
      ref &&
      event.ref &&
      (Number(ref.book) !== Number(event.ref.book) ||
        Number(ref.page) !== Number(event.ref.page))
    )
      throw Error('Conflicting transfer references')
    if (ref && !event.ref) event.ref = ref
    const price = Number(a.saleprice)
    if (price > 0 && Number.isSafeInteger(price)) {
      if (event.price !== null && event.price !== price)
        throw invalidSourceRecord;
      event.price = price
    }
    events.set(d, event)
  }
  return [...events.values()].sort((a, b) => (a.date < b.date ? 1 : -1))
}
function allocation(event) {
  if (!(event.price > 1)) return null
  const same =
    "saledate='" + event.date + "T00:00:00' AND saleprice=" + event.price
  const ref = event.ref
  const refs = ref
    ? [0, 1, 2, 3, 4].map(
        (n) => "'" + ref.book + '/' + ' '.repeat(n) + ref.page + "'",
      )
    : []
  const where = ref
    ? '(' + same + ') OR book_page IN (' + refs.join(',') + ')'
    : same
  return { $select: ['count(distinct map_lot) as parcels'], $where: [where] }
}
function unique(data) {
  if (
    !Array.isArray(data) ||
    data.length !== 1 ||
    !/^[1-9]\d*$/.test(data[0].parcels)
  )
    throw Error('Missing allocation count')
  return data[0].parcels === '1'
}
const bad =
  /\b(?:UNKNOWN|UNNAMED|NO NAME|UNKN|NA|NOT APPLICABLE|UNDEVELOPED|NOT PROVIDED|TBA|PENDING|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNDEFINED|VARIOUS|MULTIPLE|NONE|NULL|NO ADDRESS|NO STREET|NOT AVAILABLE|NOT ASSIGNED|VACANT|TBD|UNK|PO BOX|N\/A)\b/
function streetParts(raw) {
  const tokens = raw.replace(/\./g, '').split(' ')
  const dir = /^(?:[NS][EW]?|[EW])$/
  const post =
    tokens.length > 2 && dir.test(tokens.at(-1)) ? tokens.pop() : null
  const suffixes = {
    STREET: 'St',
    ST: 'St',
    AVE: 'Ave',
    AV: 'Ave',
    AVENUE: 'Ave',
    ROAD: 'Rd',
    RD: 'Rd',
    DRIVE: 'Dr',
    DR: 'Dr',
    COURT: 'Ct',
    CT: 'Ct',
    CIRCLE: 'Cir',
    CIR: 'Cir',
    LANE: 'Ln',
    LN: 'Ln',
    PLACE: 'Pl',
    PL: 'Pl',
    WAY: 'Way',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    TERRACE: 'Ter',
    TER: 'Ter',
    PARKWAY: 'Pkwy',
    PKWY: 'Pkwy',
    HIGHWAY: 'Hwy',
    HWY: 'Hwy',
    TRAIL: 'Trl',
    TRL: 'Trl',
    SQUARE: 'Sq',
    SQ: 'Sq',
    PATH: 'Path',
    PARK: 'Park',
    PK: 'Park',
    LOOP: 'Loop',
    PIKE: 'Pike',
    TURNPIKE: 'Tpke',
    TPKE: 'Tpke',
    EXT: 'Ext',
  }
  const suffix = tokens.length > 1 ? suffixes[tokens.at(-1)] : null
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    tokens.some((t) => dir.test(t)) ||
    /\b(?:APT|UNIT|SUITE|STE|REAR|LOT|BLDG|FLOOR|UNITS|UNKN|NA)\b| \d+$/.test(
      name,
    ) ||
    (!suffix && tokens.length > 1)
  )
    throw invalidSourceRecord;
  return {
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
  }
}
function address(a) {
  const line = clean(a.address),
    u = unit(a)
  const m = /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9 .'-]+)$/.exec(line)
  if (
    !m ||
    bad.test(line) ||
    (u &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(u) ||
        bad.test(u) ||
        /^(?:0+|REAR|SIDE|UNIT|APT|STE|SUITE)$/.test(u)))
  )
    throw invalidSourceRecord;
  // The publisher supplies a street and unit only. The owner address is separate.
  return {
    street_number: m[1],
    ...streetParts(m[2]),
    unit_identifier: u || null,
    city_name: null,
    state_code: 'MA',
    postal_code: null,
    plus_four_postal_code: null,
    country_code: 'US',
    county_name: 'Middlesex',
    route_number: null,
  }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const id = caps.find((c) => c.name === 'history')?.request
    .multiValueQueryString.map_lot[0]
  if (
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const used = new Set()
  async function read(name, q) {
    const req = caps.find((c) => c.name === name)?.request,
      actual = req?.multiValueQueryString
    if (
      req?.url !== url ||
      req.method !== 'GET' ||
      !actual ||
      Object.keys(actual).length !== Object.keys(q).length ||
      Object.keys(q).some(
        (k) => JSON.stringify(q[k]) !== JSON.stringify(actual[k]),
      )
    )
      throw Error('Unexpected Cambridge query')
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
    used.add(name)
    return JSON.parse(await readCapture(name))
  }
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_history',
    )
  }
  const rows = await read('history', query(id))
  const a = records(rows, id)
  const site = address(a)
  const code = clean(a.stateclasscode)
  const prop = { parcel_identifier: id, property_legal_description_text: null }
  if (/^102/.test(code)) {
    prop.property_type = 'Unit'
    prop.ownership_estate_type = 'Condominium'
  } else if (/^13[012]/.test(code)) prop.property_type = 'LandParcel'
  else if (
    Number(a.condition_yearbuilt) > 0 ||
    Number(a.buildingvalue) > 0 ||
    Number(a.interior_livingarea) > 0
  )
    prop.property_type = 'Building'
  else throw Error('Unclear property class')
  if (/^1\d\d/.test(code)) prop.property_usage_type = 'Residential'
  if (/^3\d\d/.test(code)) prop.property_usage_type = 'Commercial'
  if (/^4\d\d/.test(code)) prop.property_usage_type = 'Industrial'
  if (/^104/.test(code)) prop.structure_form = 'Duplex'
  else if (/^105/.test(code)) prop.structure_form = 'Triplex'
  else if (/^TOWNHSE-(END|MID)$/.test(clean(a.exterior_style)))
    prop.structure_form = 'TownhouseRowhouse'
  const year = Number(a.condition_yearbuilt)
  if (
    Number.isInteger(year) &&
    year >= 1600 &&
    year <= Number(a.yearofassessment)
  )
    prop.property_structure_built_year = year
  if (/^[1-9]\d*$/.test(a.interior_numunits))
    prop.number_of_units = Number(a.interior_numunits)
  if (clean(a.zoning) && !bad.test(clean(a.zoning)))
    prop.zoning = clean(a.zoning)
  if (/^[1-9]\d+$/.test(a.interior_livingarea))
    prop.livable_floor_area = a.interior_livingarea
  await emit('property', prop)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    lot: null,
    block: null,
    section: null,
    township: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Cambridge assessments ' + id + '.json',
    original_url:
      url + '?map_lot=' + id + '&%24order=yearofassessment%20DESC&%24limit=101',
  })
  await link('property_has_file', 'property', 'file')
  const events = sales(rows)
  if (!events.length) throw Error('No valid sale')
  for (const [i, event] of events.entries()) {
    const key = 'sales_history_' + i,
      name = 'allocation' + i
    const sale = { ownership_transfer_date: event.date }
    const q = allocation(event)
    if (q && unique(await read(name, q)))
      sale.purchase_price_amount = event.price
    await emit('sales_history', sale, key)
    // This schema permits only one primary sale. All prior transfers retain their source links.
    if (i === 0) await link('property_has_sales_history', 'property', key)
    if (q)
      await link(
        'sales_history_has_source_http_request',
        key,
        'source_http_request_' + name,
      )
    if (i === 0) await link('sales_history_has_file', key, 'file')
  }
  if (caps.length !== used.size) throw Error('Unexpected capture')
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
