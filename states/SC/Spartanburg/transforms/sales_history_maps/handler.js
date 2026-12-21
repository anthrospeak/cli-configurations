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
    county_name: 'Spartanburg',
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
const url =
  'https://maps.spartanburgcounty.org/server/rest/services/GIS/CAMA_Parcels/FeatureServer/0/query'
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function situs(p) {
  const city = norm(p.StreetCommunity),
    zip = clean(p.StreetZip)
  const street = [p.StreetNumber, p.StreetDirection, p.StreetName]
    .map(norm)
    .filter(Boolean)
    .join(' ')
  if (
    !city ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    /\b(UNK|UNKNOWN|TBD|TBA|NA|NONE|NULL|UNASSIGNED|NOT AVAILABLE|UNINCORPORATED)\b/.test(
      city,
    ) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-\d{4})?$/.test(zip)) ||
    clean(p.StreetHalf) ||
    clean(p.StreetLot) ||
    norm(p.PropertyLocation) !== street + ' ' + city ||
    !/^[1-9]\d*[A-Z]?$/.test(norm(p.StreetNumber)) ||
    !norm(p.StreetName) ||
    (clean(p.StreetDirection) &&
      !/^(N|S|E|W|NW|SW|NE|SE)$/.test(norm(p.StreetDirection)))
  )
    throw invalidSourceRecord;
  const site = siteAddress(street)
  const units = [
    ...norm(p.LegalDescription).matchAll(
      /\b(?:UNIT|APT|SUITE) #?([A-Z0-9-]+)/g,
    ),
  ]
  if (
    units.some((m) => m[1] !== site.unit_identifier) ||
    (p.Units > 1 && !site.unit_identifier)
  )
    throw invalidSourceRecord;
  site.city_name = city
  site.postal_code = zip.slice(0, 5) || null
  site.plus_four_postal_code = zip.slice(6) || null
  return site
}
function transfer(p) {
  if (!Number.isSafeInteger(p.SaleDate) || p.SaleDate <= Date.UTC(1900, 0, 1))
    return null
  const day = new Date(p.SaleDate).toISOString()
  if (!day.endsWith('T00:00:00.000Z') || day.slice(0, 10) === '9999-12-31')
    throw Error('Invalid CAMA sale date')
  const sale = { ownership_transfer_date: day.slice(0, 10) }
  if (p.SaleAmount != null) {
    if (!Number.isFinite(p.SaleAmount) || p.SaleAmount < 0)
      throw Error('Invalid sale amount')
    if (
      !/MULTI[- ]?(?:PARCEL|LOT)|OTHER (?:PROPERTY|PARCEL)|ADDITIONAL PARCEL|\bPARCELS\b|\bLOTS\b|INCLUDES MAP/.test(
        norm(p.LegalDescription + ' ' + p.MiscTxt),
      )
    )
      sale.purchase_price_amount = p.SaleAmount
  }
  return sale
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const list = input.captures.captures
  const r = list[0]?.request,
    q = r?.multiValueQueryString
  const id = q?.where?.[0]?.match(
    /^MAPNUMBER='([1-9]-[0-9A-Z]{2}-[0-9A-Z]{2}-\d{3}\.\d{2})'$/,
  )?.[1]
  if (
    !id ||
    list.length !== 1 ||
    list[0].name !== 'cama' ||
    r.method !== 'GET' ||
    r.url !== url ||
    Object.keys(q).length !== 5 ||
    Object.values(q).some((a) => !Array.isArray(a) || a.length !== 1) ||
    q.outFields?.[0] !== '*' ||
    q.outSR?.[0] !== '4326' ||
    q.returnGeometry?.[0] !== 'true' ||
    q.f?.[0] !== 'json' ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('cama'))
  const feature = data.features?.[0],
    p = feature?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    p?.MAPNUMBER !== id ||
    !Number.isInteger(p.AccountNumber) ||
    p.AccountNumber <= 0 ||
    p.CardCount > 1
  )
    throw invalidSourceRecord;
  const site = situs(p),
    sale = transfer(p)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const source = 'source_http_request_cama'
  async function emit(type, fields, key = type) {
    await writeJson(key, fields)
    await link(type + '_has_source_http_request', key, source)
  }
  await writeJson(source, r)
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents.cama,
  )
  const legal = clean(p.LegalDescription) || null
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type: 'LandParcel',
  }
  if (clean(p.SUBDIVISION)) property.subdivision = clean(p.SUBDIVISION)
  else {
    const match = legal?.match(/^LOT [A-Z0-9-]+ (.+?) SUBDIVISION\b/i)
    if (match) property.subdivision = match[1]
  }
  const use = norm(p.LandUse)
  if (/^RESIDENTIAL/.test(use)) property.property_usage_type = 'Residential'
  else if (/^COMMERCIAL/.test(use)) property.property_usage_type = 'Commercial'
  if (Number.isInteger(p.Units) && p.Units > 0)
    property.number_of_units = p.Units
  if (
    p.YearBuilt >= 1000 &&
    p.YearBuilt < 9999 &&
    Number.isInteger(p.YearBuilt)
  ) {
    property.property_structure_built_year = p.YearBuilt
    if (clean(p.BuildingType)) property.build_status = 'Improved'
  }
  const lotNo = legal?.match(/^LOT ([A-Z0-9-]+)\b/i)?.[1]
  if (lotNo && clean(p.LotNumber) && lotNo !== clean(p.LotNumber))
    throw Error('Conflicting lot')
  const location = {
    lot: clean(p.LotNumber) || lotNo || null,
    township: null,
    range: null,
    section: legal?.match(/\b(?:SECTION|SEC) ([A-Z0-9-]+)\b/i)?.[1] || null,
    block: legal?.match(/\b(?:BLOCK|BLK) ([A-Z0-9-]+)\b/i)?.[1] || null,
    latitude: null,
    longitude: null,
  }
  for (const [type, fields, rel] of [
    ['property', property],
    ['normalized_address', site, 'address'],
    ['location', location, 'location'],
    [
      'file',
      {
        name: 'Spartanburg County CAMA ' + id,
        original_url:
          url +
          '?where=' +
          encodeURIComponent(q.where[0]).replace(/'/g, '%27') +
          '&outFields=%2A&outSR=4326&returnGeometry=true&f=json',
      },
      'file',
    ],
  ]) {
    await emit(type, fields)
    if (rel) await link('property_has_' + rel, 'property', type)
  }
  if (sale) {
    await emit('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
  }
  if (!sale) throw noPublishedTransfer;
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
