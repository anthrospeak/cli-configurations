// MassGIS L3_ASSESS. LOC_ID can identify multiple assessment rows for condos.
const service =
  'https://arcgisserver.digital.mass.gov/arcgisserver/rest/services/AGOL/MassachusettsPropertyTaxParcels/FeatureServer/'
const towns = [
  11, 15, 17, 21, 28, 32, 34, 39, 45, 54, 64, 77, 80, 84, 97, 103, 110, 124,
  125, 134, 138, 140, 147, 151, 153, 162, 179, 185, 186, 188, 202, 212, 215,
  216, 222, 226, 228, 234, 235, 241, 255, 257, 271, 277, 278, 280, 282, 287,
  290, 294, 303, 304, 311, 316, 321, 323, 328, 332, 343, 348,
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
    !Number.isSafeInteger(a.FY) ||
    a.FY < 1900 ||
    a.FY > 2100 ||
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
    a.LS_PRICE <= 1
  )
    return null
  // A repeated date/amount or recorded reference is not a per-parcel allocation.
  const clauses = [
    "(LS_DATE='" + a.LS_DATE + "' AND LS_PRICE=" + a.LS_PRICE + ')',
  ]
  if ([a.LS_BOOK, a.LS_PAGE].every((x) => /^\d+$/.test(x) && Number(x) > 0)) {
    const variants = (v) =>
      [
        ...new Set([
          v,
          String(Number(v)),
          v.padStart(4, '0'),
          v.padStart(5, '0'),
        ]),
      ]
        .map((x) => "'" + x + "'")
        .join(',')
    clauses.push(
      '(LS_BOOK IN (' +
        variants(a.LS_BOOK) +
        ') AND LS_PAGE IN (' +
        variants(a.LS_PAGE) +
        '))',
    )
  }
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
// MassGIS town numbers validate a reported CITY. Never fill a missing CITY from TOWN_ID.
const municipalities = [
  ['ASHBURNHAM', '01430'],
  ['ATHOL', '01331'],
  ['AUBURN', '01501'],
  ['BARRE', '01005'],
  ['BERLIN', '01503'],
  ['BLACKSTONE', '01504'],
  ['BOLTON', '01740'],
  ['BOYLSTON', '01505'],
  ['BROOKFIELD', '01506'],
  ['CHARLTON', '01507'],
  ['CLINTON', '01510'],
  ['DOUGLAS', '01516'],
  ['DUDLEY', '01571'],
  ['EAST BROOKFIELD', '01515'],
  ['FITCHBURG', '01420'],
  ['GARDNER', '01440'],
  [
    'GRAFTON|NORTH GRAFTON|N GRAFTON|S GRAFTON|SOUTH GRAFTON',
    '01519 01536 01560',
  ],
  ['HARDWICK', '01031 01037'],
  ['HARVARD|STILL RIVER', '01451 01467'],
  ['HOLDEN|JEFFERSON', '01520 01522'],
  ['HOPEDALE', '01747'],
  ['HUBBARDSTON', '01452'],
  ['LANCASTER', '01523'],
  ['LEICESTER|ROCHDALE', '01524 01542'],
  ['LEOMINSTER', '01453'],
  ['LUNENBURG', '01462'],
  ['MENDON', '01756'],
  ['MILFORD', '01757'],
  ['MILLBURY', '01527'],
  ['MILLVILLE', '01529'],
  ['NEW BRAINTREE', '01531'],
  ['NORTH BROOKFIELD', '01535'],
  ['NORTHBOROUGH', '01532'],
  ['NORTHBRIDGE|LINWOOD|WHITINSVILLE', '01534 01525 01588'],
  ['OAKHAM', '01068'],
  ['OXFORD|NORTH OXFORD', '01540 01537'],
  ['PAXTON', '01612'],
  ['PETERSHAM', '01366'],
  ['PHILLIPSTON', '01331'],
  ['PRINCETON', '01541'],
  ['ROYALSTON', '01368'],
  ['RUTLAND', '01543'],
  ['SHREWSBURY', '01545'],
  ['SOUTHBOROUGH', '01772'],
  ['SOUTHBRIDGE', '01550'],
  ['SPENCER', '01562'],
  ['STERLING', '01564'],
  ['STURBRIDGE|FISKDALE', '01566 01518'],
  ['SUTTON', '01590'],
  ['TEMPLETON|BALDWINVILLE|EAST TEMPLETON', '01468 01436 01438'],
  ['UPTON', '01568'],
  ['UXBRIDGE', '01569'],
  ['WARREN|W WARREN|WEST WARREN', '01083 01092'],
  ['WEBSTER', '01570'],
  ['WEST BOYLSTON', '01583'],
  ['WEST BROOKFIELD|W BROOKFIELD', '01585'],
  ['WESTBOROUGH', '01581'],
  ['WESTMINSTER', '01473'],
  ['WINCHENDON', '01475'],
  [
    'WORCESTER',
    '01601 01602 01603 01604 01605 01606 01607 01608 01609 01610 01613 01614 01615 01653 01654 01655',
  ],
]
function address(a) {
  const number = clean(a.ADDR_NUM),
    street = clean(a.FULL_STR),
    site = clean(a.SITE_ADDR),
    city = clean(a.CITY).replace(/^([NWS])\. /, '$1 '),
    zip = clean(a.ZIP).replace(' ', '-')
  // In a printed house-number range LOCATION can repeat the upper endpoint.
  const range = /^([1-9]\d{0,5})-([1-9]\d{0,5}) (.+)$/.exec(site)
  if (
    range &&
    (range[1] !== number ||
      range[3] !== street ||
      range[2] !== clean(a.LOCATION) ||
      Number(range[1]) >= Number(range[2]) ||
      /^102/.test(clean(a.USE_CODE)))
  )
    throw invalidSourceRecord;
  const streetNumber = range ? range[1] + '-' + range[2] : number
  const base = streetNumber + ' ' + street
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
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
  const units = [
    site.slice(base.length).trim(),
    range ? null : clean(a.LOCATION),
  ]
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
    county_name: 'Worcester',
    city_name: city,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(5).replace('-', '') || null,
    street_number: streetNumber,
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
  if (clean(a.STYLE) === 'HALF DUPLEX')
    prop.structure_form = 'SingleFamilySemiDetached'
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
  if (clean(a.STYLE) === 'RESTAURANT' && code === '326')
    prop.property_usage_type = 'Restaurant'
  if (
    code === '934' &&
    clean(a.STYLE) === 'EDUCATIONAL FACILITY' &&
    / PUBLIC SCHOOLS$/.test(clean(a.OWNER1))
  )
    prop.property_usage_type = 'PublicSchool'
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
