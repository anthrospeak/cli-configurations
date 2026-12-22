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
  const line = norm(raw).replace(/ ,/g, ',').replace(/,$/, '')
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
    /\b(?:UNKNOWN|UNK|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:UNKNOWN|NONE|NULL|TBD)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'York',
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

function one(list, label) {
  if (list.length !== 1) throw Error('Expected one ' + label)
  return list[0]
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  const requests = {}
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  for (const { name, request } of captures) {
    requests[name] = request
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
  }
  async function emit(type, key, value, source) {
    await writeJson(key, value)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_' + source,
    )
  }
  async function features(name) {
    const data = JSON.parse(await readCapture(name))
    if (data.error || data.exceededTransferLimit || !data.features)
      throw invalidSourceRecord;
    return data.features
  }
  const id = requests.parcels.multiValueQueryString.where[0].match(
    /^TAXMAPID='(\d{10})'$/,
  )?.[1]
  if (
    !id ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;

  const parcel = one(await features('parcels'), 'parcel')
  const p = parcel.attributes
  if (
    p.ParcelID !== id ||
    p.TAXMAPID !== id ||
    !Number.isSafeInteger(p.AprAccNum) ||
    p.AprAccNum <= 0
  )
    throw invalidSourceRecord;
  const a = siteAddress(p.PropertyAddress)
  const legalUnit = norm(p.LegalDescription).match(
    /^UNIT #?([A-Z0-9-]+)\b/,
  )?.[1]
  if (legalUnit && a.unit_identifier && legalUnit !== a.unit_identifier)
    throw Error('Conflicting parcel unit')
  if (legalUnit) a.unit_identifier = legalUnit
  if (
    /^RESIDENTIAL/.test(p.LandUseDesc) &&
    /^(?:MULTIPLE|VARIOUS)\b/.test(norm(p.LegalDescription))
  )
    throw Error('Multiple sites')
  await emit('normalized_address', 'normalized_address', a, 'parcels')
  const rows = {}
  for (const table of ['DeedHistory']) {
    const key = table.toLowerCase()
    if (
      requests[key].multiValueQueryString.where[0] !==
      'PropertyID=' + p.AprAccNum
    )
      throw Error('Wrong assessor request')
    rows[table] = (await features(key)).map((f) => f.attributes)
    if (
      rows[table].some(
        (r) => (r.PropertyID ?? r.propertyid ?? r.Propertyid) !== p.AprAccNum,
      )
    )
      throw invalidSourceRecord;
  }
  const apartments = /APARTMENT/i.test(p.BldgTypeDesc)
  const nursing = /CONVALESCENT/i.test(p.BldgTypeDesc)
  const property = {
    parcel_identifier: id,
    property_legal_description_text: p.LegalDescription?.trim() || null,
    property_type: 'LandParcel',
  }
  if (p.BldgTypeDesc === 'Residential')
    property.property_usage_type = 'Residential'
  if (nursing) property.property_usage_type = 'SanitariumConvalescentHome'
  else if (apartments || /^RESIDENTIAL/.test(p.LandUseDesc))
    property.property_usage_type = 'Residential'
  else if (/^COMMERCIAL/.test(p.LandUseDesc))
    property.property_usage_type = 'Commercial'
  if (p.ImprovedStatus === 'Improved') property.build_status = 'Improved'
  if (p.YearBuilt > 1000) property.property_structure_built_year = p.YearBuilt
  if (p.subdivision?.trim()) property.subdivision = p.subdivision.trim()
  const units = Number(p.Complex?.match(/\b(\d+)\s+(?:TOTAL\s+)?UNITS\b/i)?.[1])
  if (apartments && units && !/\bWITH\b/i.test(p.Complex)) {
    property.number_of_units = units
    if (units > 10) property.structure_form = 'MultiFamilyMoreThan10'
  }
  await emit('property', 'property', property, 'parcels')
  await link('property_has_address', 'property', 'normalized_address')

  await emit(
    'location',
    'location',
    {
      lot:
        p.LotNumber?.trim() ||
        p.LegalDescription?.match(/^LOT +(\d+)\b/i)?.[1] ||
        null,
      block: null,
      township: null,
      range: null,
      section: null,
      latitude: null,
      longitude: null,
    },
    'parcels',
  )
  await link('property_has_location', 'property', 'location')
  const history = rows.DeedHistory.sort(
    (a, b) => b.SaleDate - a.SaleDate || b.OBJECTID - a.OBJECTID,
  )
  if (
    p.TransferBook &&
    p.TransferPage &&
    !history.some(
      (r) =>
        r.Book === p.TransferBook &&
        r.Page === p.TransferPage &&
        (!p.DateSold || r.SaleDate === p.DateSold) &&
        (p.SalePrice == null || p.SalePrice === r.SalePrice),
    )
  )
    throw Error('Conflicting parcel transfer')
  if (new Set(history.map((r) => r.OBJECTID)).size !== history.length)
    throw Error('Repeated York deed row')
  if (!history.length) throw Error('No York transfers')
  const primary =
    history.find(
      (r) => r.Book === p.TransferBook && r.Page === p.TransferPage,
    ) || history[0]
  for (const [i, r] of history.entries()) {
    if (!Number.isFinite(r.SaleDate)) throw Error('Undated transfer')
    const key = r === primary ? 'sales_history' : 'sales_history_' + (i + 1)
    const sale = {
      ownership_transfer_date: new Date(r.SaleDate).toISOString().slice(0, 10),
    }
    if (Number.isFinite(r.SalePrice) && r.SalePrice >= 0)
      sale.purchase_price_amount = r.SalePrice
    await emit('sales_history', key, sale, 'deedhistory')
    if (r === primary) await link('property_has_sales_history', 'property', key)
  }
  // The standalone Sales History schema has one direct sale link and no deed or party links.
  await emit(
    'file',
    'file',
    {
      name: 'York County Patriot deed history',
      original_url: requests.deedhistory.url,
    },
    'deedhistory',
  )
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["buildings","buildingsketcharea","land","ownership","propmain","sfyi"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
