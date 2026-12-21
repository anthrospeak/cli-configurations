const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const parcelPattern = /^(?!00000\.0000$)\d{5}\.\d{4}$/
function validId(id) {
  if (typeof id !== 'string' || !parcelPattern.test(id) || !/[1-9]/.test(id))
    throw invalidSourceRecord;
  return id
}
function site(street, city, zip, sub) {
  if ([street, city, zip, sub].some((v) => v != null && typeof v !== 'string'))
    throw invalidSourceRecord;
  const line = clean(street).toUpperCase(),
    town = clean(city).toUpperCase(),
    postal = clean(zip)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '.-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PLZ|PATH|PASS|PT|SQ|ALY|VW|CV|WALK|RDG|HL)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE |SPC )([A-Z0-9-]+))?$/.exec(
      line,
    )
  const other = clean(sub)
    .toUpperCase()
    .replace(/^(?:# ?|UNIT |APT |STE |SUITE |SPC )/, '')
  const unit = m?.[6] || other
  if (
    !m ||
    /^9{4,}$/.test(m[1]) ||
    /\b(?:BLDG|LOT|UNDETERMINED|ADDRESS UNKNOWN|NOT ASSIGNED|NO STREET|UNADDRESSED|UNDEFINED)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|APT|UNIT|SUITE|STE|SPC|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(?:UNKNOWN|NONE|NULL|NA|N A|UNK|TBD|UNASSIGNED|UNAVAILABLE|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNNAMED|UNNUMBERED|NO NAME|MULTIPLE|VACANT|WITHHELD|REDACTED|INVALID|XXX+|PENDING)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    (other && other !== unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (town && !/^[A-Z][A-Z '.-]*$/.test(town)) ||
    (postal && !/^99\d{3}(?:-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Spokane',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
    route_number: null,
  }
}
function selector(input, params) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id as text is accepted')
  return validId(input.parcel_id.replace(/^063-/, ''))
}

// Spokane County Assessor, ResidentialCompSales, ArcGIS item 5805ca391e5f4c1ca6f0e58aee0d46a6.
// This is a residential comparables view. A sale may be repeated per improvement.
const url =
  'https://services1.arcgis.com/ozNll27nt9ZtPWOn/arcgis/rest/services/ResidentialCompSales/FeatureServer/0/query'
function query(id) {
  return {
    where: ["PARCELID='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function exciseQuery(rows) {
  const numbers = rows.map((r) => "'" + r.a.EXCISENUMBER + "'").sort()
  return {
    where: ['EXCISENUMBER IN (' + numbers.join(',') + ')'],
    outFields: ['row_num,PARCELID,EXCISENUMBER,TRANSDT,RECORDDT,SALEAMNT'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function features(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw invalidSourceRecord;
  const seen = new Set()
  for (const { attributes: a } of data.features) {
    if (
      !Number.isSafeInteger(a.row_num) ||
      a.row_num < 1 ||
      seen.has(a.row_num)
    )
      throw Error('Repeated sale feature')
    seen.add(a.row_num)
  }
  return data.features
}
function iso(n) {
  if (
    !Number.isSafeInteger(n) ||
    n % 86400000 ||
    n < Date.UTC(1901, 0, 1) ||
    n > Date.now()
  )
    throw invalidSourceRecord;
  return new Date(n).toISOString().slice(0, 10)
}
function select(data, id) {
  validId(id)
  const entries = new Map()
  let address, location
  for (const { attributes: a, geometry: g } of features(data)) {
    if (
      a.PARCELID !== id ||
      typeof a.EXCISENUMBER !== 'string' ||
      !/^\d{9}$/.test(a.EXCISENUMBER) ||
      !clean(a.DOCNAME) ||
      (a.SALEAMNT !== null &&
        (!Number.isSafeInteger(a.SALEAMNT) || a.SALEAMNT < 0))
    )
      throw invalidSourceRecord;
    const date = iso(a.TRANSDT),
      recorded = iso(a.RECORDDT)
    if (
      date > recorded ||
      ![date.slice(0, 4), recorded.slice(0, 4)].includes(a.SALESYEAR)
    )
      throw invalidSourceRecord;
    const addr = site(a.SITEADDRESS)
    if (address && JSON.stringify(address) !== JSON.stringify(addr))
      throw invalidSourceRecord;
    address = addr
    if (
      data.spatialReference?.wkid !== 4326 ||
      !(
        Number.isFinite(g?.x) &&
        Number.isFinite(g.y) &&
        g.x > -118.1 &&
        g.x < -117 &&
        g.y > 47 &&
        g.y < 48.1
      ) ||
      (location && (location.latitude !== g.y || location.longitude !== g.x))
    )
      throw invalidSourceRecord;
    location = {
      latitude: g.y,
      longitude: g.x,
      section: null,
      township: null,
      range: null,
      block: null,
      lot: null,
    }
    const previous = entries.get(a.EXCISENUMBER)
    if (previous) {
      if (
        [
          'TRANSDT',
          'RECORDDT',
          'SALEAMNT',
          'DOCNAME',
          'GRANTOR',
          'GRANTEE',
        ].some((k) => previous.a[k] !== a[k])
      )
        throw Error('Conflicting excise transfer')
      previous.ids.push(a.row_num)
    } else entries.set(a.EXCISENUMBER, { a, date, recorded, ids: [a.row_num] })
  }
  const rows = [...entries.values()].sort(
    (a, b) =>
      b.a.TRANSDT - a.a.TRANSDT ||
      b.a.RECORDDT - a.a.RECORDDT ||
      Number(b.a.EXCISENUMBER) - Number(a.a.EXCISENUMBER),
  )
  return { rows, address, location }
}
// Verify the same transactions in the same published layer. The sale amount is
// shared when another parcel appears under the excise number. No split is stated.
function allocations(rows, data) {
  const groups = new Map(rows.map((r) => [r.a.EXCISENUMBER, []]))
  for (const { attributes: a } of features(data)) {
    if (!groups.has(a.EXCISENUMBER)) throw Error('Unexpected excise response')
    groups.get(a.EXCISENUMBER).push(a)
  }
  const results = new Set()
  for (const { a, ids } of rows) {
    const related = groups.get(a.EXCISENUMBER)
    const own = related.filter((b) => b.PARCELID === a.PARCELID)
    if (
      own.length !== ids.length ||
      own.some(
        (b) =>
          !ids.includes(b.row_num) ||
          ['TRANSDT', 'RECORDDT', 'SALEAMNT'].some((k) => b[k] !== a[k]),
      )
    )
      throw Error('Incomplete or conflicting excise verification')
    if (related.length === own.length && a.SALEAMNT != null)
      results.add(a.EXCISENUMBER)
  }
  return results
}

function request(cap, name, expected) {
  const req = cap?.request,
    q = req?.multiValueQueryString
  if (
    cap?.name !== name ||
    req?.method !== 'GET' ||
    req.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]),
    )
  )
    throw Error('Conflicting sales request')
  return req
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [sale, excise, ...more] = input.captures.captures
  const data = JSON.parse(await readCapture('sales'))
  const id = validId(data.features?.[0]?.attributes?.PARCELID)
  const { address, rows, location } = select(data, id)
  const req = request(sale, 'sales', query(id)),
    verification = request(excise, 'excise', exciseQuery(rows))
  const source =
    url +
    '?where=PARCELID%3D%27' +
    id +
    '%27&outFields=*&returnGeometry=true&outSR=4326&f=json'
  if (more.length || input.captures.sourceUrl !== source)
    throw invalidSourceRecord;
  const priced = allocations(rows, JSON.parse(await readCapture('excise')))
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const src = 'source_http_request_sales',
    check = 'source_http_request_excise'
  for (const [key, value, name] of [
    [src, req, 'sales'],
    [check, verification, 'excise'],
  ]) {
    await writeJson(key, value)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
  }
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, src)
  }
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
    property_usage_type: 'Residential',
  })
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  for (const [i, { a, date, recorded }] of rows.entries()) {
    const key = 'sales_history_' + (i + 1),
      file = 'file_' + (i + 1)
    const item = { ownership_transfer_date: date }
    if (priced.has(a.EXCISENUMBER)) item.purchase_price_amount = a.SALEAMNT
    await emit('sales_history', item, key)
    await link('sales_history_has_source_http_request', key, check)
    await emit(
      'file',
      {
        name:
          'Spokane County excise ' +
          a.EXCISENUMBER +
          ' · ' +
          clean(a.DOCNAME) +
          ' · recorded ' +
          recorded,
        original_url: source.replaceAll('*', '%2A'),
      },
      file,
    )
    await link('property_has_file', 'property', file)
    if (!i) {
      await link('property_has_sales_history', 'property', key)
      await link('sales_history_has_file', key, file)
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
