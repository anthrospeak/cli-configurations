const url = 'https://maps.lex-co.com/agstserver/rest/services/Property/MapServer/4/query'
const validId = (id) =>
  typeof id === 'string' && /^\d{6}-\d{2}-\d{3}$/.test(id) && id !== '000000-00-000'
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const feature = data.features[0]
  const p = feature.attributes
  if (p?.TMS !== id || p.TMS_No_Dash !== id.replace(/-/g, '') || p.Restricted)
    throw invalidSourceRecord;
  return feature
}

const clean = (x) => (x ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const placeholder =
  /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE|KNOWN|FOUND)|NONE|NULL|TBD|VACANT|NO (?:NAME|ADDRESS|SITUS)|NA|N\/A|TBA|UNDETERMINED|UNNAMED|MISSING|NO PROPERTY ADDRESS|NO STREET|UNDISCLOSED|REDACTED|WITHHELD|RESTRICTED|MULTIPLE|PENDING|VARIOUS|ADDRESS PENDING)\b/
const suffixes = {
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
  POINTE: 'Pt',
  TURNPIKE: 'Tpke',
}
function suffix(text) {
  return suffixes[text] || Object.values(suffixes).find((s) => s.toUpperCase() === text)
}
function address(num, street, ending, city, state, zip, extra, legal) {
  const unitPattern = /(?:^|\s)(?:(?:UNIT|APT|STE|SUITE)(?:\s+#?|#)|#)\s*([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = street.match(unitPattern)
  const secondary = extra.match(unitPattern)
  if (
    (extra && (!secondary || secondary.index !== 0)) ||
    (inline && secondary && inline[1] !== secondary[1])
  )
    throw Error('Ambiguous additional address')
  const unit = inline?.[1] || secondary?.[1] || null
  if (inline) street = street.slice(0, inline.index)
  const legalUnits = [...legal.matchAll(/\bUNIT\s+#?([A-Z0-9-]+)\b/g)]
  if (
    (unit && /\bUNIT\s+[^ ]+\s*(?:&|,|\bAND\b)\s*[A-Z0-9]/.test(legal)) ||
    legalUnits.some((m) => m[1] !== unit) ||
    (unit && (/^0+$/.test(unit) || placeholder.test(unit)))
  )
    throw invalidSourceRecord;
  const words = street.split(' ')
  const dir = /^(?:N|S|E|W|NW|NE|SW|SE)$/
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null
  const post = !ending && words.length > 1 && dir.test(words.at(-1)) ? words.pop() : null
  let type = suffix(ending)
  if (ending && !type) throw Error('Unrecognized street suffix')
  if (!ending && words.length > 1 && suffix(words.at(-1))) type = suffix(words.pop())
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(num) ||
    !/^[A-Z0-9][A-Z0-9 '\-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /^\d+ /.test(name) ||
    /\b(?:APT|STE|UNIT|SUITE|BLDG|LOT|PO BOX|P O BOX|RR|N|E|W|S|NW|NE|SW|SE)\b/.test(name) ||
    !/^[A-Z][A-Z '\-]*$/.test(city) ||
    placeholder.test(name + ' ' + city) ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^(?!00000|99999)\d{5}(-\d{4})?$/.test(zip)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    street_number: num,
    street_name: name,
    street_suffix_type: type || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const q = req?.multiValueQueryString
  const id = /^TMS='([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (
    !validId(id) ||
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    req.method !== 'GET' ||
    req.url !== url ||
    Object.keys(q).length !== 5 ||
    q.where.length !== 1 ||
    q.outFields?.join() !== '*' ||
    q.f?.join() !== 'json' ||
    q.returnGeometry?.join() !== 'true' || q.outSR?.join() !== '4326' ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const { attributes: p } = parcel(data, id)
  if (clean(p.PropAddr_State) !== 'SC' || clean(p.PropAddr3))
    throw Error('Invalid state or multiple situs addresses')
  const legal = clean(p.Legal_1_2)
  const site = address(
    clean(p.PropAddr_Num),
    clean(p.PropAddr_Str),
    clean(p.PropAddr_Suf),
    clean(p.PropAddr_City),
    clean(p.PropAddr_State),
    clean(p.PropAddr_Zip),
    clean(p.PropAddr2),
    [legal, clean(p.Legal_3)].join(' '),
  )
  site.county_name = 'Lexington'
  if (
    site.unit_identifier &&
    /CONDOMINIUM/.test(clean(p.PropTypeDesc)) &&
    /\bUNIT\b/.test(legal) &&
    !/\bUNIT\s+#?[A-Z0-9-]+\b/.test(legal)
  )
    throw invalidSourceRecord;
  if (/CONDOMINIUM/.test(clean(p.PropTypeDesc)) && !site.unit_identifier)
    throw invalidSourceRecord;
  let index = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++index })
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
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text:
      [p.Legal_1_2, p.Legal_3]
        .map((s) => s?.trim())
        .filter(Boolean)
        .join(' ') || null,
  }
  const sub = legal.match(/^(.+?) LOT [\w-]+(?: BLK [\w-]+)?$/)
  if (sub && !/^(?:PT|PART|TRACT|PORTION|PARCEL)\b/.test(sub[1])) property.subdivision = sub[1]
  if (clean(p.Zoning)) property.zoning = clean(p.Zoning)
  const use = clean(p.PropTypeDesc)
  if (/\bRESIDENTIAL\b/.test(use)) property.property_usage_type = 'Residential'
  else if (/\bCOMMERCIAL\b/.test(use)) property.property_usage_type = 'Commercial'
  else if (/\bINDUSTRIAL\b/.test(use)) property.property_usage_type = 'Industrial'
  else if (p.AG === 'AG YES') property.property_usage_type = 'Agricultural'
  const years = [...new Set([p.YearBuilt, p.ComYearBuilt].filter(Boolean))]
  if (years.some((y) => !Number.isInteger(y) || y < 1600 || y >= 3000))
    throw invalidSourceRecord;
  if (years.length === 1) property.property_structure_built_year = years[0]
  if (/\bIMPROVED\b/.test(use) || years.length) property.build_status = 'Improved'
  if (/\bVACANT\b/.test(use)) {
    if (years.length) throw invalidSourceRecord;
    property.build_status = 'VacantLand'
  }
  if (Number.isInteger(p.SqftLA) && p.SqftLA >= 10) property.livable_floor_area = String(p.SqftLA)
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const lot = clean(p.Lot_Number) || null
  const legalLot = legal.match(/\bLOT ([A-Z0-9-]+)\b/)?.[1]
  if (lot && legalLot && lot !== legalLot) throw invalidSourceRecord;
  const inBounds = (lon, lat) =>
    Number.isFinite(lat) && Number.isFinite(lon) && lat > 33 && lat < 35 && lon > -82 && lon < -80
  if (!inBounds(p.Long_Cntrd, p.Lat_Cntrd)) throw Error('Invalid centroid')
  await emit('location', {
    township: null,
    section: null,
    range: null,
    lot: lot || legalLot || null,
    block: legal.match(/\b(?:BLK|BLOCK) ([A-Z0-9-]+)\b/)?.[1] || null,
    latitude: p.Lat_Cntrd,
    longitude: p.Long_Cntrd,
  })
  await link('property_has_location', 'property', 'location')
  const year = p.TaxYearValues
  if (!Number.isInteger(year) || year < 1900 || year > 2999) throw invalidSourceRecord;
  const tax = {
    tax_year: year,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  const amounts = {
    TaxableLand: 'property_land_amount',
    TaxableBldg: 'property_building_amount',
    TaxableTotal: 'property_taxable_value_amount',
    AsmtTotal: 'property_assessed_value_amount',
    MktTotal: 'property_market_value_amount',
  }
  let populated = false
  for (const key of [...Object.keys(amounts), 'AsmtLand', 'AsmtBldg', 'HSEXPASMT', 'LREXPASMT']) {
    if (p[key] == null) continue
    if (!Number.isFinite(p[key]) || p[key] < 0) throw Error('Invalid amount ' + key)
    if (amounts[key]) {
      tax[amounts[key]] = p[key]
      if (p[key] > 0) populated = true
    }
  }
  if (!populated) throw Error('No assessment values')
  for (const prefix of ['Taxable', 'Asmt']) {
    const [land, bldg, total] = ['Land', 'Bldg', 'Total'].map((x) => p[prefix + x])
    if ([land, bldg, total].every(Number.isFinite) && Math.abs(land + bldg - total) > 1)
      throw Error('Conflicting ' + prefix + ' totals')
  }
  await emit('tax', tax)
  await link('property_has_tax', 'property', 'tax')
  // Residency and homestead may apply to different levies. Never sum them.
  for (const key of ['HSEXPASMT', 'LREXPASMT']) {
    if (!(p[key] > 0)) continue
    const name = 'tax_exemption_' + key.toLowerCase()
    await emit(
      'tax_exemption',
      {
        tax_year: year,
        exemption_type: key === 'HSEXPASMT' ? 'Homestead' : null,
        exemption_value: p[key],
      },
      name,
    )
    // The schema allows one direct exemption. Source-link both when present.
    if (key === 'HSEXPASMT' || !(p.HSEXPASMT > 0)) await link('tax_has_exemptions', 'tax', name)
  }
  await emit('file', {
    name: 'Lexington parcel valuation ' + id + ' ' + year,
    original_url: url + '?where=TMS%3D%27' + id + '%27&outFields=%2A&returnGeometry=true&outSR=4326&f=json',
  })
  await link('property_has_file', 'property', 'file')
  await link('tax_has_file', 'tax', 'file')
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
