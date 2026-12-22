const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const suffix = {
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  ST: 'St',
  STREET: 'St',
  LN: 'Ln',
  LANE: 'Ln',
  CT: 'Ct',
  COURT: 'Ct',
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  PL: 'Pl',
  PLACE: 'Pl',
  CV: 'Cv',
  COVE: 'Cv',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  PIKE: 'Pike',
  TER: 'Ter',
  TERRACE: 'Ter',
  TRL: 'Trl',
  TRAIL: 'Trl',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  PT: 'Pt',
  POINT: 'Pt',
  SQ: 'Sq',
  SQUARE: 'Sq',
  XING: 'Xing',
  CROSSING: 'Xing',
  WALK: 'Walk',
  LOOP: 'Loop',
  TRCE: 'Trce',
  TRACE: 'Trce',
  PASS: 'Pass',
  ALY: 'Aly',
  ALLEY: 'Aly',
  RUN: 'Run',
  RDG: 'Rdg',
  RIDGE: 'Rdg',
  PARK: 'Park',
  GRV: 'Grv',
  GROVE: 'Grv',
}
function address(street, city, state, zip, unit = null) {
  const placeholder =
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNDEFINED|UNADDRESSED|VACANT|TBA|UNNAMED|NONE|NULL|TBD|NA|N\/A|NOT (?:AVAILABLE|ASSIGNED)|NO ADDRESS|TEST|INVALID)\b/
  if (
    [street, city, unit].some((v) => placeholder.test(clean(v))) ||
    (clean(unit) && !/^[A-Z0-9]+(?:[- ]?[A-Z0-9]+)*$/.test(clean(unit)))
  )
    throw invalidSourceRecord;
  const parts = clean(street).replace(/\./g, '').split(' ')
  const number = parts.shift()
  const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const post = parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  // Broadway is the named street. It has no separate suffix.
  const broadway = parts.length === 1 && parts[0] === 'BROADWAY'
  const type = broadway ? null : suffix[parts.pop()]
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(zip))
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    (!type && !broadway) ||
    !parts.length ||
    !postal ||
    /^(?:00000|99999)$/.test(postal[1]) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(parts.join(' ')) ||
    !/^[A-Z][A-Z '-]+$/.test(clean(city)) ||
    !/^[A-Z]{2}$/.test(clean(state))
  )
    throw invalidSourceRecord
  return {
    country_code: 'US',
    state_code: clean(state),
    city_name: clean(city),
    postal_code: postal[1],
    plus_four_postal_code: postal[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: parts.join(' '),
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: clean(unit) || null,
    route_number: null,
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const parcel = captures.find((c) => c.name.startsWith('parcel-'))
  const id = parcel?.name.slice(7).toUpperCase()
  if (
    !/^\d{5}[A-Z0-9]{6,10}$/.test(id) ||
    captures.length !== 2 ||
    new Set(captures.map((c) => c.name)).size !== 2
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture(parcel.name))
  const p = data.features?.[0]?.attributes
  if (
    parcel.request.url !==
      'https://maps.nashville.gov/arcgis/rest/services/Cadastral/Parcels/MapServer/0/query' ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    p.APN !== id ||
    p.STANPAR !== id ||
    parcel.request.multiValueQueryString?.where?.length !== 1 ||
    parcel.request.multiValueQueryString?.where?.[0] !== "STANPAR='" + id + "'" ||
    !Number.isSafeInteger(p.ParID) ||
    p.ParID <= 0
  )
    throw invalidSourceRecord;
  const fraction = clean(p.PropFraction)
  const street = clean(p.PropHouse + ' ' + p.PropStreet)
  const numbered = clean(p.PropHouse + ' ' + fraction + ' ' + p.PropStreet)
  const suite = clean(p.PropSuite)
  const full = clean(p.PropAddr)
  if (
    clean(p.PropState) !== 'TN' ||
    !p.PropHouse ||
    !p.PropStreet ||
    (fraction && !/^(?:[A-Z]|1\/[24]|3\/4)$/.test(fraction)) ||
    (clean(p.UnitID) && clean(p.UnitID) !== clean(p.PropSuite)) ||
    (suite
      ? full !== numbered + ' #' + suite && full !== numbered + ' ' + suite
      : full !== numbered)
  )
    throw invalidSourceRecord;
  const situs = {
    ...address(street, p.PropCity, p.PropState, p.PropZip, p.PropSuite),
    ...(fraction ? { street_number: clean(p.PropHouse + ' ' + fraction) } : {}),
    county_name: 'Davidson',
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  const sources = {}
  for (const [i, c] of captures.entries()) {
    const name = 'source_http_request_' + i
    sources[c.name] = name
    await writeJson(name, c.request)
    const doc = input.capture_documents?.[c.name]
    if (doc) await link('source_http_request_has_source_document', name, doc)
  }
  async function entity(type, key, value, ...from) {
    await writeJson(key, value)
    for (const src of from) await link(type + '_has_source_http_request', key, sources[src])
  }
  await entity('normalized_address', 'normalized_address', situs, parcel.name)
  async function history(kind) {
    const ref = captures.find((c) => c.name === kind)
    const rows = JSON.parse(await readCapture(kind))
    if (
      ref.request.url !== 'https://maps.nashville.gov/parcelservice/' + kind + 'history/' + p.ParID ||
      !Array.isArray(rows) ||
      !rows.length ||
      rows.some((x) => x.pin !== String(p.ParID)) ||
      rows.filter((x) => x.status === 'Current').length !== 1
    )
      throw invalidSourceRecord;
    return rows
  }
  function iso(s) {
    if (!/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) throw Error('Invalid Metro date')
    const [m, d, y] = s.split('/')
    const value = y + '-' + m.padStart(2, '0') + '-' + d.padStart(2, '0')
    if (new Date(value).toISOString().slice(0, 10) !== value) throw invalidSourceRecord;
    return value
  }
  const use = clean(p.LUDesc)
  const propertyType = {
    'SINGLE FAMILY': 'SingleFamily',
    DUPLEX: 'Duplex',
    TRIPLEX: '3Units',
    QUADRUPLEX: '4Units',
    'ZERO LOT LINE': 'SingleFamily',
    'RESIDENTIAL CONDO': 'Condominium',
    APARTMENT: 'Apartment',
    'MOBILE HOME': 'MobileHome',
  }[use]
  const legal = clean(p.LegalDesc)
  const plat = /^LOT (\d+[A-Z]?) (?:BLK (\w+) )?(?:SEC \.?\d+ )?(.+?)(?: SEC\.? \d+)?$/.exec(legal)
  const property = {
    parcel_identifier: id,
    property_type: propertyType ?? (/VACANT/.test(use) ? 'VacantLand' : 'LandParcel'),
    property_legal_description_text: p.LegalDesc || null,
    zoning: p.Zoning || null,
  }
  if (propertyType) property.property_usage_type = 'Residential'
  if (plat && !/\b(?:LOT|LOTS|PT|PART|TRACT)\b/.test(plat[3])) property.subdivision = plat[3]
  await entity('property', 'property', property, parcel.name)
  await link('property_has_address', 'property', 'normalized_address')
  await entity(
    'location',
    'location',
    { lot: plat?.[1] ?? null, block: plat?.[2] ?? null, section: null, township: null, range: null },
    parcel.name,
  )
  await link('property_has_location', 'property', 'location')
  const source = 'assessment'
  await entity(
    'file',
    'file',
    {
      original_url: captures.find((c) => c.name === source).request.url,
      name: 'Metro Nashville ' + source + ' history',
    },
    source,
  )
  await link('property_has_file', 'property', 'file')
  // Historical assessment columns are shifted in this service: e.g. landAssessValue
  // repeats totalApprValue. Use only the validated appraisal breakdown, plus
  // the current parcel layer's independently reported assessed total.
  const seen = new Set()
  for (const [i, r] of (await history('assessment')).entries()) {
    const effective = iso(r.effectiveDate)
    const amounts = [r.landApprValue, r.improveApprValue, r.totalApprValue]
    if (!amounts.every((v) => /^\d+(\.\d+)?$/.test(v))) throw Error('Incomplete assessment breakdown')
    const [land, improvement, market] = amounts.map(Number)
    if (land + improvement !== market) throw Error('Assessment components disagree')
    const tax = {
      tax_year: Number(effective.slice(0, 4)),
      property_land_amount: land,
      property_building_amount: improvement,
      property_market_value_amount: market,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    }
    const sources = ['assessment']
    if (r.status === 'Current') {
      if (
        effective !== new Date(p.AssessDate).toISOString().slice(0, 10) ||
        land !== p.LandAppr ||
        improvement !== p.ImprAppr ||
        market !== p.TotlAppr
      )
        throw invalidSourceRecord;
      if ([p.TotlAssd, p.LandAssd, p.ImprAssd].every(Number.isFinite)) {
        if (p.TotlAssd !== p.LandAssd + p.ImprAssd) throw Error('Assessed components disagree')
        tax.property_assessed_value_amount = p.TotlAssd
      }
      sources.push(parcel.name)
    }
    const key = JSON.stringify(tax)
    if (seen.has(key)) continue
    seen.add(key)
    const name = 'tax_' + i
    await entity('tax', name, tax, ...sources)
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file')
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["owner"])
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
