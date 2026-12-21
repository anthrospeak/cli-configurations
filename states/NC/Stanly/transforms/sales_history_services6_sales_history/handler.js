const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const missing =
  /\b(?:UNKNOWN|UNK|NULL|NONE|NA|TBD|UNASSIGNED|UNNAMED|NOT ASSIGNED|NO ADDRESS|NO NAME|MULTIPLE|VACANT|UNDEFINED|NOT AVAILABLE|NO SITUS|PO BOX|P O BOX|AND|OR|UNADDRESSED|UNAVAILABLE|TBA)\b/
function unitId(value) {
  const unit = clean(value).replace(/^(?:UNIT |APT |SUITE |STE |#)\s*/, '')
  if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || missing.test(unit))
    throw invalidSourceRecord;
  return unit
}
function address(raw) {
  const line = clean(raw)
  if (typeof raw !== 'string' || missing.test(line) || /[\r\n]/.test(raw))
    throw Error('Missing or ambiguous property address')
  const unit = / (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift(),
    dir = /^(N|S|W|E|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    last === 'TR'
      ? 'Trl'
      : 'St Rd Ave Dr Ln Cir Ct Blvd Trl Hwy Way Pl Ter Path Loop Pkwy Ext Run Aly Cv Pt Bnd Sq'
          .split(' ')
          .find((s) => s.toUpperCase() === last)
  const name = words.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z][A-Z0-9 '-]*$/.test(name) ||
    (/\b(?:UNIT|APT|SUITE|STE|BOX|LOT|BLDG|\d+)\b/.test(name) && !/^NC \d+$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Stanly',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit ? unitId(unit[1]) : null,
    route_number: null,
  }
}
function iso(value) {
  if (
    !Number.isSafeInteger(value) ||
    value === 0 ||
    value === 18991230 ||
    value === 19000101 ||
    value <= Date.UTC(1900, 0, 1, 23) ||
    value >= Date.UTC(2100, 0, 1)
  )
    return null
  return new Date(value).toISOString().slice(0, 10)
}
// Only the count for this deed in the same layer is requested. No other parcel rows are retrieved.
async function transfer(a, read, index) {
  const date = iso(a.DateSold)
  if (!date) return {}
  const sale = { ownership_transfer_date: date },
    result = { sale }
  if ([a.DeedBook, a.DeedPage].every((v) => Number.isSafeInteger(v) && v > 0)) {
    result.deed = { book: String(a.DeedBook), page: String(a.DeedPage) }
    if (
      Number.isSafeInteger(a.SaleAmount) &&
      a.SaleAmount > 0 &&
      !/\b(?:MULTI|MULTIPLE|PARCELS|TRACTS)\b/.test(clean(a.DeedName || a.LegalDesc1))
    ) {
      result.proof = 'deed' + index
      const refs = await read(result.proof, {
        where: ['DeedBook=' + a.DeedBook + ' AND DeedPage=' + a.DeedPage],
        returnCountOnly: ['true'],
        f: ['json'],
      })
      if (
        refs.error ||
        refs.exceededTransferLimit ||
        !Number.isSafeInteger(refs.count) ||
        refs.count < 1
      )
        throw Error('Missing deed references')
      if (refs.count === 1) sale.purchase_price_amount = a.SaleAmount
    }
  }
  return result
}
function building(p, identifier) {
  const built = p.YearBuilt
  if (clean(p.Description1) === 'VACANT' && !built && !p.FinishedArea)
    return {
      parcel_identifier: identifier,
      property_type: 'LandParcel',
      property_legal_description_text: clean(p.LegalDesc1) || null,
    }
  if (!Number.isInteger(built) || built < 1600 || built >= 2100)
    throw Error('No unambiguous building year')
  const property = {
    parcel_identifier: identifier,
    property_type: 'Building',
    build_status: 'Improved',
    property_structure_built_year: built,
    property_legal_description_text: clean(p.LegalDesc1) || null,
  }
  const use = {
    DWELLING: 'Residential',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
    AGRICULTURAL: 'Agricultural',
  }[clean(p.Description1)]
  if (use) property.property_usage_type = use
  if (Number.isInteger(p.FinishedArea) && p.FinishedArea >= 10)
    property.livable_floor_area = String(p.FinishedArea)
  return property
}
const endpoint =
  'https://services6.arcgis.com/w1igg0Q14weqYXUh/arcgis/rest/services/parcel_records_base_2/FeatureServer/20/query'
const valid = /^[1-9]\d{0,8}$/
async function load(id, read) {
  const data = await read('record', {
    where: ['ParcelID=' + id],
    outFields: ['*'],
    returnGeometry: ['false'],
    orderByFields: ['DateSold DESC, OBJECTID DESC'],
    f: ['json'],
  })
  if (data.error || data.exceededTransferLimit || !data.features?.length)
    throw invalidSourceRecord;
  const rows = data.features.map((f) => f.attributes)
  const p = rows[0],
    site = address(p.PhyStreetAddr)
  const seen = new Set()
  for (const a of rows) {
    if (
      String(a.ParcelID) !== id ||
      !Number.isSafeInteger(a.OBJECTID) ||
      seen.has(a.OBJECTID) ||
      !iso(a.DateSold) ||
      JSON.stringify(address(a.PhyStreetAddr)) !== JSON.stringify(site) ||
      a.TownshipDesc !== p.TownshipDesc ||
      a.YearBuilt !== p.YearBuilt ||
      a.FinishedArea !== p.FinishedArea ||
      a.Description1 !== p.Description1
    )
      throw invalidSourceRecord;
    seen.add(a.OBJECTID)
  }
  const property = building(p, String(p.ParcelID))
  const location = clean(p.TownshipDesc)
    ? { township: clean(p.TownshipDesc), range: null, section: null, block: null, lot: null }
    : null
  const sales = []
  rows.sort((a, b) => b.DateSold - a.DateSold || b.OBJECTID - a.OBJECTID)
  for (const a of rows) sales.push(await transfer(a, read, sales.length + 1))
  return { site, property, location, sales }
}
async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const q = caps.find((c) => c.name === 'record')?.request.multiValueQueryString
  const id = /^ParcelID=([1-9]\d*)$/.exec(q?.where?.[0])?.[1]
  if (
    !id ||
    !valid.test(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const used = new Set()
  const record = await load(id, async (name, expected) => {
    const req = caps.find((c) => c.name === name)?.request
    const actual = req?.multiValueQueryString
    if (
      used.has(name) ||
      req?.method !== 'GET' ||
      req.url !== endpoint ||
      Object.keys(actual || {}).length !== Object.keys(expected).length ||
      Object.keys(expected).some((k) => JSON.stringify(expected[k]) !== JSON.stringify(actual[k]))
    )
      throw Error('Unexpected capture ' + name)
    used.add(name)
    await writeJson('source_http_request_' + name, req)
    return JSON.parse(await readCapture(name))
  })
  if (used.size !== caps.length) throw Error('Extra captures')
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++seq, from, to })
  const cite = (type, key, source) =>
    link(type + '_has_source_http_request', key, 'source_http_request_' + source)
  async function put(type, data, key = type) {
    await writeJson(key, data)
    await cite(type, key, 'record')
    return key
  }
  const { site, property, location } = record
  await put('property', property)
  await put('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  if (location) {
    await put('location', location)
    await link('property_has_location', 'property', 'location')
  }
  await put('file', {
    name: 'Stanly County GIS sales' + ' ' + id,
    original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  // Sales History has one direct relationship. Keep every older sale with its own source link.
  for (const [i, { sale, proof }] of record.sales.entries()) {
    const key = await put('sales_history', sale, 'sales_history_' + (i + 1))
    if (proof) await cite('sales_history', key, proof)
    if (!i) await link('sales_history_has_file', key, 'file')
    if (!i) await link('property_has_sales_history', 'property', key)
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
