// MassGIS L3_ASSESS. LOC_ID can identify multiple assessment rows for condos.
const service =
  'https://arcgisserver.digital.mass.gov/arcgisserver/rest/services/AGOL/MassachusettsPropertyTaxParcels/FeatureServer/'
const towns = [
  1, 42, 44, 52, 82, 83, 118, 122, 123, 131, 142, 145, 146, 169, 171, 173, 182,
  219, 231, 239, 240, 250, 251, 264, 310, 322, 338,
]
const scope = 'TOWN_ID IN (' + towns.join(',') + ')'
const clean = (s) =>
  s == null ? '' : String(s).trim().toUpperCase().replace(/\s+/g, ' ')
const locId = (id) =>
  typeof id === 'string' && /^[FM]_\d{5,7}_\d{6,8}$/.test(id)
// MA_PROP_ID is MassGIS's unique assessor record key, including individual units.
const validId = (id) =>
  locId(id) ||
  (typeof id === 'string' &&
    /^M[0-9]{3}_[A-Z0-9][A-Z0-9 ._/-]{0,29}$/.test(id) &&
    id === id.trim() &&
    towns.includes(Number(id.slice(1, 4))))
function parcelQuery(id) {
  if (!validId(id)) throw invalidSourceRecord;
  return {
    where: [
      scope + ' AND ' + (locId(id) ? 'LOC_ID' : 'MA_PROP_ID') + "='" + id + "'",
    ],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features
}
function assessment(data, id) {
  const features = rows(data)
  if (features.length !== 1)
    throw invalidSourceRecord;
  const a = features[0].attributes
  if (
    !locId(a.LOC_ID) ||
    (locId(id) ? a.LOC_ID : a.MA_PROP_ID) !== id ||
    !towns.includes(a.TOWN_ID) ||
    !Number.isSafeInteger(a.OBJECTID) ||
    !clean(a.PROP_ID) ||
    clean(a.MA_PROP_ID) !==
      'M' + String(a.TOWN_ID).padStart(3, '0') + '_' + clean(a.PROP_ID)
  )
    throw invalidSourceRecord;
  return a
}
function date(a) {
  const d = clean(a.LS_DATE)
  if (
    !/^(?:18|19|20)\d{6}$/.test(d) ||
    ['18991230', '18991231', '19000101', '19700101'].includes(d) ||
    Number(d.slice(0, 4)) > a.FY
  )
    return null
  const iso = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6)
  const parsed = new Date(iso)
  return Number.isFinite(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === iso
    ? iso
    : null
}
function allocationQuery(a) {
  if (
    !date(a) ||
    !/^\d{8}$/.test(a.LS_DATE) ||
    !Number.isSafeInteger(a.LS_PRICE) ||
    a.LS_PRICE <= 0
  )
    return null
  // A repeated date/amount or recorded reference is not a per-parcel allocation.
  const clauses = [
    "(LS_DATE='" + a.LS_DATE + "' AND LS_PRICE=" + a.LS_PRICE + ')',
  ]
  if ([a.LS_BOOK, a.LS_PAGE].every((x) => /^\d+$/.test(x) && Number(x) > 0))
    clauses.push(
      "(LS_BOOK='" + a.LS_BOOK + "' AND LS_PAGE='" + a.LS_PAGE + "')",
    )
  // A certificate-style book reference can stand alone in this county.
  if (/^C[0-9]+$/.test(a.LS_BOOK) && !clean(a.LS_PAGE))
    clauses.push("LS_BOOK='" + a.LS_BOOK + "'")
  if (/^[A-Z0-9-]+$/.test(a.REG_ID || '') && !/^0+$/.test(a.REG_ID))
    clauses.push("REG_ID='" + a.REG_ID + "'")
  return {
    where: [scope + ' AND (' + clauses.join(' OR ') + ')'],
    returnCountOnly: ['true'],
    f: ['json'],
  }
}
function count(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid sale allocation count')
  return data.count
}
const bad =
  /\b(?:UNKNOWN|UNNAMED|NO NAME|UNKN|NA|NOT APPLICABLE|UNDEVELOPED|NOT PROVIDED|TBA|PENDING|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNDEFINED|VARIOUS|MULTIPLE|NONE|NULL|NO ADDRESS|NO STREET|NOT AVAILABLE|NOT ASSIGNED|VACANT|TBD|UNK|PO BOX|N\/A)\b/
function streetParts(raw) {
  // Normalize possessive punctuation so the final S is not read as a directional.
  const tokens = raw
    .replace(/([A-Z])['`’]S\b/g, '$1S')
    .replace(/[`’]/g, "'")
    .replace(/\./g, '')
    .split(' ')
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
    TERR: 'Ter',
    MEWS: 'Mews',
    PASS: 'Pass',
    CORNER: 'Cor',
    HEIGHTS: 'Hts',
    LANDING: 'Lndg',
    WALK: 'Walk',
    COVE: 'Cv',
    PINES: 'Pnes',
    KNOLL: 'Knl',
    GLEN: 'Gln',
    HOLLOW: 'Holw',
    POINT: 'Pt',
    RUN: 'Run',
    HILL: 'Hl',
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
    !/^[A-Z0-9 '+-]+$/.test(name) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    tokens.some((t) => dir.test(t)) ||
    /\b(?:APT|UNIT|SUITE|STE|REAR|LOT|BLDG|FLOOR|UNITS|UNKN|NA)\b/.test(name) ||
    (/ \d+$/.test(name) && !suffix) ||
    (!suffix &&
      tokens.length > 1 &&
      (!/^[A-Z' -]+$/.test(name) ||
        tokens.some((t) => suffixes[t]) ||
        tokens.some((t) =>
          /^(?:BACK|FRONT|SIDE|UPPER|LOWER|BASEMENT|REAR|FL|RM|BOX|BUILDING|DOOR|UNITS?|APARTMENT|SPACE|SHOP|TRAILER|PH|PENTHOUSE|[A-Z])$/.test(
            t,
          ),
        )))
  )
    throw invalidSourceRecord;
  return {
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
  }
}
// MassGIS town numbers validate a reported CITY. Never fill a missing CITY from TOWN_ID.
const municipalities = [
  ['ABINGTON', '02351'],
  ['BRIDGEWATER', '02324'],
  ['BROCKTON', '02301 02302'],
  ['CARVER', '02330 02355 02366'],
  ['DUXBURY', '02332'],
  ['EAST BRIDGEWATER', '02333'],
  ['HALIFAX', '02338'],
  ['HANOVER', '02339'],
  ['HANSON', '02341'],
  ['HINGHAM', '02043'],
  ['HULL', '02045'],
  ['KINGSTON', '02364'],
  ['LAKEVILLE', '02347'],
  ['MARION', '02738'],
  ['MARSHFIELD', '02050 02051 02059 02065'],
  ['MATTAPOISETT', '02739'],
  ['MIDDLEBORO|MIDDLEBOROUGH', '02346'],
  ['NORWELL', '02061'],
  ['PEMBROKE', '02359'],
  ['PLYMOUTH', '02360 02345 02381 02362'],
  ['PLYMPTON', '02367'],
  ['ROCHESTER', '02770'],
  ['ROCKLAND', '02370'],
  ['SCITUATE', '02066 02060 02040'],
  [
    'WAREHAM|E WAREHAM|EAST WAREHAM|W WAREHAM|WEST WAREHAM|ONSET|BUZZARDS BAY',
    '02538 02532 02571 02576 02558',
  ],
  ['WEST BRIDGEWATER', '02379'],
  ['WHITMAN', '02382'],
]
function address(a) {
  const number = clean(a.ADDR_NUM),
    street = clean(a.FULL_STR),
    site = clean(a.SITE_ADDR),
    city = clean(a.CITY)
      .replace(/^E\. BRIDGEWATER$/, 'EAST BRIDGEWATER')
      .replace(/^W\. BRIDGEWATER$/, 'WEST BRIDGEWATER')
      .replace(/^NORWELL MA$/, 'NORWELL'),
    zip = clean(a.ZIP)
  const base = number + ' ' + street
  if (
    !/^[1-9]\d{0,5}(?:[A-Z]| 1\/2| *- *[1-9]\d{0,5})?$/.test(number) ||
    !street ||
    bad.test(site) ||
    !(site === base || site.startsWith(base + ' ')) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    bad.test(city) ||
    city === 'NA' ||
    (zip && !/^0\d{4}(?:-?\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  const [places, postcodes] = municipalities[towns.indexOf(a.TOWN_ID)]
  if (
    !places.split('|').includes(city) ||
    (zip && !postcodes.split(' ').includes(zip.slice(0, 5)))
  )
    throw Error('Conflicting or unsupported municipal situs')
  const parts = streetParts(street)
  if (
    clean(a.FULL_STR_STD) &&
    JSON.stringify(parts) !== JSON.stringify(streetParts(clean(a.FULL_STR_STD)))
  )
    throw Error('Conflicting standardized street')
  const condo = /^102/.test(clean(a.USE_CODE))
  if (condo && /^\d/.test(site.slice(base.length).trim()) && !clean(a.LOCATION))
    throw invalidSourceRecord;
  const units = [site.slice(base.length).trim(), clean(a.LOCATION)]
    .filter(Boolean)
    .map((s) => {
      const m =
        /^(?:(?:UNIT|APT|SUITE|STE)(?:\s+#?\s*|#)|#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(
          s,
        )
      const unit =
        m?.[1] || (condo && /^(?:[A-Z]|[A-Z]?\d+[A-Z]?)$/.test(s) ? s : null)
      if (
        !unit ||
        bad.test(unit) ||
        /^(?:0+|NA|REAR|SIDE|TBA|UNIT|APT|PENDING|SUITE|STE|NONE|TBA)$/.test(
          unit,
        )
      )
        throw invalidSourceRecord;
      return unit
    })
  if (new Set(units).size > 1 || (condo && !units.length))
    throw Error('Conflicting or missing condo unit')
  return {
    country_code: 'US',
    state_code: 'MA',
    county_name: 'Plymouth',
    city_name: city,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(5).replace('-', '') || null,
    street_number: number,
    ...parts,
    unit_identifier: units[0] || null,
    route_number: null,
  }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures,
    used = new Set()
  const id = captures
    .find((c) => c.name === 'source')
    ?.request.multiValueQueryString.where[0].match(
      /(?:LOC_ID|MA_PROP_ID)='([^']+)'$/,
    )?.[1]
  if (
    !validId(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function read(name, layer, filters) {
    const req = captures.find((c) => c.name === name)?.request
    const q = req?.multiValueQueryString
    if (
      req?.url !== service + layer + '/query' ||
      req.method !== 'GET' ||
      !q ||
      Object.keys(q).length !== Object.keys(filters).length ||
      Object.keys(filters).some(
        (k) => JSON.stringify(q[k]) !== JSON.stringify(filters[k]),
      )
    )
      throw Error('Unexpected ' + name + ' request')
    used.add(name)
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
    return JSON.parse(await readCapture(name))
  }
  async function emit(type, value, key = type, source = 'source') {
    await writeJson(key, value)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_' + source,
    )
  }
  const a = assessment(await read('source', 4, parcelQuery(id)), id)
  const site = address(a)
  const identifier = locId(id) ? a.LOC_ID : a.MA_PROP_ID
  const code = clean(a.USE_CODE).slice(0, 3)
  const residential = /^1\d\d$/.test(code)
  const land = /^13[012]$/.test(code)
  const prop = {
    parcel_identifier: identifier,
    property_legal_description_text: null,
  }
  if (code === '102') {
    prop.property_type = 'Unit'
    prop.ownership_estate_type = 'Condominium'
  } else if (land) prop.property_type = 'LandParcel'
  else if (
    a.YEAR_BUILT > 0 ||
    a.BLDG_VAL > 0 ||
    a.BLD_AREA > 0 ||
    a.RES_AREA > 0
  )
    prop.property_type = 'Building'
  else throw Error('Unsupported property classification')
  if (residential) prop.property_usage_type = 'Residential'
  if (/^3\d\d$/.test(code)) prop.property_usage_type = 'Commercial'
  if (/^4\d\d$/.test(code)) prop.property_usage_type = 'Industrial'
  if (
    ['CONDO TOWNHOME', 'TOWNHOUSE', 'TOWNHOME', 'TNHS'].includes(clean(a.STYLE))
  )
    prop.structure_form = 'TownhouseRowhouse'
  if (clean(a.STYLE) === 'DUPLEX') prop.structure_form = 'Duplex'
  if (clean(a.STYLE) === 'TRIPLEX') prop.structure_form = 'Triplex'
  if (code === '102' && clean(a.STYLE) === 'DET CONDO')
    prop.structure_form = 'SingleFamilyDetached'
  if (
    Number.isInteger(a.YEAR_BUILT) &&
    a.YEAR_BUILT >= 1600 &&
    a.YEAR_BUILT <= a.FY
  )
    prop.property_structure_built_year = a.YEAR_BUILT
  if (Number.isInteger(a.UNITS) && a.UNITS > 0) prop.number_of_units = a.UNITS
  if (clean(a.ZONING) && !bad.test(clean(a.ZONING)))
    prop.zoning = clean(a.ZONING)
  await emit('property', prop)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  // The required location schema has no field for MassGIS map or CAMA identifiers.
  await emit('location', {
    lot: null,
    block: null,
    section: null,
    township: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  const query = Object.entries(parcelQuery(id))
    .map(
      ([key, [val]]) =>
        key +
        '=' +
        encodeURIComponent(val)
          .replace(/\(/g, '%28')
          .replace(/\)/g, '%29')
          .replace(/'/g, '%27')
          .replace(/\*/g, '%2A'),
    )
    .join('&')
  await emit('file', {
    name: 'MassGIS assessment ' + id + '.json',
    original_url: service + '4/query?' + query,
  })
  await link('property_has_file', 'property', 'file')
  const transfer = date(a)
  if (transfer) {
    const sale = { ownership_transfer_date: transfer }
    const allocation = allocationQuery(a)
    if (allocation && count(await read('allocation', 4, allocation)) === 1)
      sale.purchase_price_amount = a.LS_PRICE
    await emit('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    if (allocation)
      await link(
        'sales_history_has_source_http_request',
        'sales_history',
        'source_http_request_allocation',
      )
    await link('sales_history_has_file', 'sales_history', 'file')
  } else throw Error('Missing or invalid last sale date')
  if (captures.length !== used.size) throw invalidSourceRecord;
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
  const other = new Set(["boundary"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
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
