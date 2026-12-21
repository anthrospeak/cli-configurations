const layer =
  'https://gis.berkeleycountysc.gov/arcgis/rest/services/desktop/internet_map/MapServer/4/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  const tms = id.replace(/-/g, '')
  if (
    p.ParcelID !== id ||
    p.O_TMS !== tms ||
    (p.O_TMS_NODASH && p.O_TMS_NODASH !== tms)
  )
    throw invalidSourceRecord;
  return p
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
  TR: 'Trl',
  PASS: 'Pass',
  ALY: 'Aly',
  PATH: 'Path',
  WALK: 'Walk',
  CV: 'Cv',
  PT: 'Pt',
  BND: 'Bnd',
}
function siteAddress(raw) {
  if (typeof raw !== 'string') throw Error('Expected a site street')
  const line = norm(raw)
  const unit = line.match(/,? (?:APT|UNIT|STE|SUITE|#) *([A-Z0-9-]+)$/)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const street_post_directional_text = dir(parts.at(-1))
  if (street_post_directional_text) parts.pop()
  const route = /^(?:US |SC )?(?:HWY|HIGHWAY) ([1-9]\d{0,3}[A-Z]?)$/.exec(
    parts.join(' '),
  )
  const street_suffix_type = route ? null : suffix[parts.pop()]
  const street_pre_directional_text = parts.length > 1 ? dir(parts[0]) : null
  if (street_pre_directional_text) parts.shift()
  const street_name = parts.join(' ')
  if (
    !route &&
    parts
      .slice(0, -1)
      .some((word, i) => suffix[word] && /^\d/.test(parts[i + 1]))
  )
    throw Error('Multiple numbered streets')
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(street_number) ||
    (!route && !street_suffix_type) ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    /\b(?:NOT APPLICABLE|PENDING|NOT SET|ADDRESS UNKNOWN|UNDEFINED|UNDEVELOPED|NO NAME|UNASSIGNED|NOT KNOWN|NO SITE|NONUMBER|UNSPECIFIED|INVALID|TEST|UNKNOWN|UNK|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:UNKNOWN|NONE|NULL|TBD|0+|NA|UNASSIGNED|N-A)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Berkeley',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_pre_directional_text,
    street_post_directional_text,
    street_suffix_type,
    unit_identifier: unit?.[1] || null,
    route_number: route?.[1] || null,
  }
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

  const request = requests.parcels
  const query = request?.multiValueQueryString
  const id = query?.where
    ?.join()
    .match(/^ParcelID='(\d{3}-\d\d-\d\d-\d{3})'$/)?.[1]
  if (
    !id ||
    query.outFields?.join() !== '*' ||
    query.f?.join() !== 'json' ||
    query.outSR?.join() !== '4326' ||
    query.returnGeometry?.join() !== 'true' ||
    Object.keys(query).length !== 5 ||
    captures.length !== 1 ||
    request.method !== 'GET' ||
    request.url !== layer ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcels'))
  const p = parcel(data, id)
  // City, StateProvince and Zip belong to the owner, even for an identical street.
  const site = siteAddress(p.GIS_Address)
  await emit('normalized_address', 'normalized_address', site, 'parcels')
  await emit(
    'property',
    'property',
    {
      parcel_identifier: id,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    },
    'parcels',
  )
  await link('property_has_address', 'property', 'normalized_address')
  await emit(
    'location',
    'location',
    {
      section: p.Section_?.trim() || null,
      township: null,
      range: null,
      block: null,
    },
    'parcels',
  )
  await link('property_has_location', 'property', 'location')
  const date =
    Number.isSafeInteger(p.SaleDate) &&
    p.SaleDate > Date.UTC(1800, 0, 1) &&
    p.SaleDate <= Date.now() &&
    p.SaleDate !== 0
      ? new Date(p.SaleDate).toISOString().slice(0, 10)
      : null
  if (date && !['1899-12-30', '1899-12-31', '1900-01-01'].includes(date)) {
    const sale = { ownership_transfer_date: date }
    if (Number.isFinite(p.SalePrice) && p.SalePrice >= 0)
      sale.purchase_price_amount = p.SalePrice
    await emit('sales_history', 'sales_history', sale, 'parcels')
    await link('property_has_sales_history', 'property', 'sales_history')
  } else throw Error('No dated Berkeley sale')
  await emit(
    'file',
    'file',
    { name: 'Berkeley County parcel sale', original_url: request.url },
    'parcels',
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
