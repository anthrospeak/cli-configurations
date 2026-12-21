// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Extract one Tulare PIN, normalize the situs and omit ambiguous sale amounts.
const url = 'https://realestatedataset.com/data/latest/county=06107.csv'
const header =
  'id,street,unit,city,state,zip,lat,lng,parcel_apn,county_fips,property_type,beds,baths,sqft,lot_sqft,year_built,heating_type,central_air,pool,garage,waterfront,fireplace,basement,last_sold_price,last_sold_date'
const valid = (id) => typeof id === 'string' && /^(?!0{12}|9{12})\d{12}$/.test(id)

// In this release each CSV record occupies one line. Parse quoted commas
// and escaped quotes before comparing the APN, including duplicate rows.
function parse(line) {
  const fields = []
  const cell = /(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/y
  for (;;) {
    const m = cell.exec(line)
    if (!m) throw Error('Invalid CSV quoting')
    fields.push(m[1] === undefined ? m[2] : m[1].replaceAll('""', '"'))
    if (!m[3]) break
  }
  const keys = header.split(',')
  if (fields.length !== keys.length) throw Error('Unexpected Tulare CSV columns')
  return Object.fromEntries(keys.map((k, i) => [k, fields[i] || null]))
}

// Check the reported locality and ZIP together. Do not backfill from either.

function supportedPlace(city, zip) {
  const zips = {
    VISALIA: ['93291', '93292', '93277'],
    TULARE: ['93274'],
    PORTERVILLE: ['93257', '93258'],
    DINUBA: ['93618'],
    EXETER: ['93221'],
    LINDSAY: ['93247'],
    WOODLAKE: ['93286'],
    SPRINGVILLE: ['93265'],
    FARMERSVILLE: ['93223'],
    OROSI: ['93647'],
    EARLIMART: ['93219'],
    STRATHMORE: ['93267'],
    'TERRA BELLA': ['93270'],
    'THREE RIVERS': ['93271'],
    PIXLEY: ['93256'],
    IVANHOE: ['93235'],
    CUTLER: ['93615'],
    TIPTON: ['93272'],
    KINGSBURG: ['93631'],
    GOSHEN: ['93227', '93291'],
    POPLAR: ['93257'],
    RICHGROVE: ['93261'],
    ALPAUGH: ['93201'],
    POSEY: ['93260'],
    'CALIFORNIA HOT SPRINGS': ['93207'],
    DUCOR: ['93218'],
    TRAVER: ['93673'],
    'LEMON COVE': ['93244'],
    REEDLEY: ['93654'],
    WOODVILLE: ['93257', '93274'],
    BADGER: ['93603'],
    SULTANA: ['93666'],
    'ORANGE COVE': ['93646'],
    DELANO: ['93215'],
    'CAMP NELSON': ['93208', '93265'],
    YETTEM: ['93670'],
    WAUKENA: ['93282'],
    CORCORAN: ['93212'],
    PONDEROSA: ['93265'],
    ALLENSWORTH: ['93219'],
  }
  return Object.hasOwn(zips, clean(city)) && zips[clean(city)].includes(zip)
}
function site(a) {
  if (
    !Number.isFinite(a.lat) ||
    !Number.isFinite(a.lng) ||
    a.lat < 35.78 ||
    a.lat > 36.76 ||
    a.lng < -119.60 ||
    a.lng > -117.95
  )
    throw Error('Inconsistent coordinates')
  const parts = street(a.street, a.unit)
  if (a.property_type === 'condo' && !parts.unit_identifier) throw Error('Missing condo unit')
  return address(parts, clean(a.city), a.zip)
}
function select(csv, id) {
  // Fail closed if the publisher rotates /latest or serves a partial file.
  if (!valid(id) || csv.length !== 21703191 || !csv.startsWith(header + '\n') || !csv.endsWith('\n'))
    throw invalidSourceRecord;
  let a
  for (let pos = csv.indexOf(id); pos !== -1; pos = csv.indexOf(id, pos + id.length)) {
    const line = csv.slice(csv.lastIndexOf('\n', pos) + 1, csv.indexOf('\n', pos))
    const row = parse(line)
    if (row.parcel_apn?.trim() !== id) continue
    if (a || row.parcel_apn !== id) throw invalidSourceRecord;
    a = row
  }
  if (
    !a ||
    !/^stp_[a-z0-9]+$/i.test(a.id) ||
    a.county_fips !== '06107' ||
    a.state !== 'CA' ||
    ![
      'single_family',
      'townhouse',
      'multi_family',
      'manufactured',
      'apartment',
      'condo',
      'land',
    ].includes(a.property_type) ||
    !supportedPlace(clean(a.city), a.zip)
  )
    throw invalidSourceRecord;
  for (const k of ['lat', 'lng', 'lot_sqft', 'sqft', 'year_built', 'last_sold_price']) {
    if (a[k] === null) continue
    if (!(/^(?:lat|lng)$/.test(k) ? /^-?\d+(?:\.\d+)?$/ : /^[1-9]\d*$/).test(a[k]))
      throw Error('Invalid ' + k)
    a[k] = Number(a[k])
    if (!Number.isFinite(a[k]) || Math.abs(a[k]) > Number.MAX_SAFE_INTEGER)
      throw Error('Invalid ' + k)
  }
  const d = a.last_sold_date
  if (d === null && a.last_sold_price === null) return a
  if (
    !/^\d{4}-\d\d-\d\d$/.test(d) ||
    d < '1800-01-01' ||
    ['1899-12-30', '1900-01-01'].includes(d) ||
    d > '2026-06-03' ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw invalidSourceRecord;
  // The last two columns are integer USD and ISO date. Even a duplicate
  // without a PIN can indicate that the consideration is shared.
  if (a.last_sold_price !== null) {
    const pair = ',' + a.last_sold_price + ',' + d + '\n'
    const first = csv.indexOf(pair)
    if (first < 0 || csv.indexOf(pair, first + 1) >= 0) a.last_sold_price = null
  }
  return a
}

const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NO CITY|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|PLACEHOLDER|NOT FOUND)\b/
function street(text, separateUnit) {
  if (typeof text !== 'string' || (separateUnit != null && typeof separateUnit !== 'string'))
    throw Error('Invalid street or unit')
  const line = clean(text).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)?.[1],
    separate = clean(separateUnit)
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |SPACE |SPC |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate)
  )
    throw invalidSourceRecord;
  const unit = marker.exec(separate)?.[1] || separate || inline || null
  if (
    (inline && unit !== inline) ||
    (unit && /^(?:0+|UNIT|APT|STE|SUITE|SPC|SPACE|BLDG|LOT)$/.test(unit)) ||
    invalid.test(line.replaceAll('.', '') + ' ' + separate)
  )
    throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words.at(-1)) && words.length > 2 ? words.pop() : null
  const suffixes = {
    AVENUE: 'Ave',
    STREET: 'St',
    COURT: 'Ct',
    BOULEVARD: 'Blvd',
    DRIVE: 'Dr',
    PLACE: 'Pl',
    CIRCLE: 'Cir',
    ROAD: 'Rd',
    LANE: 'Ln',
    TRAIL: 'Trl',
    PARKWAY: 'Pkwy',
    HIGHWAY: 'Hwy',
    TERRACE: 'Ter',
  }
  const suffix =
    suffixes[words.at(-1)] ||
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd Rdg St Ter Trl Way Xing'
      .split(' ')
      .find((t) => t.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const name = words.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:BOX|P O|APT|UNIT|SUITE|STE|SPC|SPACE|BLDG|LOT|PARCEL|TRLR|FLOOR|N|S|W|E|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /^\d+ /.test(name) ||
    (!suffix && !/^(?:ROAD|AVENUE|HIGHWAY|HWY|STATE ROUTE) \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}
function address(parts, city, zip) {
  if (!/^[A-Z][A-Z '-]+$/.test(city) || invalid.test(city) || !/^93\d{3}(?:-\d{4})?$/.test(zip))
    throw Error('Missing or invalid situs locality')
  return {
    ...parts,
    city_name: city,
    county_name: 'Tulare',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
  }
}
function writer({ writeRelationship, writeJson, input }, capture) {
  const req = 'source_http_request'
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  async function entity(type, data, index = '') {
    const name = type + index
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, req)
    return name
  }
  async function property(fields, site, location, name, original_url) {
    // The request schema requires escaping '=' in the path. Replay with
    // decodeURIComponent(request.url), or use the literal file.original_url.
    await writeJson(req, {
      ...capture.request,
      url: capture.request.url.replace('=', '%3D'),
    })
    const doc = input.capture_documents?.[capture.name]
    if (!doc) throw Error('Missing embedded record')
    await link('source_http_request_has_source_document', req, doc)
    await entity('property', fields)
    await link('property_has_address', 'property', await entity('normalized_address', site))
    if (location)
      await link('property_has_location', 'property', await entity('location', location))
    await link(
      'property_has_file',
      'property',
      await entity('file', { name, original_url, file_format: null }),
    )
  }
  return { property, link, entity }
}

async function mapPreparedRecord(ctx) {
  const [c, ...extra] = ctx.input.captures.captures
  const id = /^parcel-(\d{12})$/.exec(c?.name)?.[1]?.toUpperCase()
  if (
    extra.length ||
    !valid(id) ||
    (ctx.input.parcel_id != null && ctx.input.parcel_id !== id) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id) ||
    c.type !== 'csv' ||
    c.path !== 'captures/' + c.name + '.csv' ||
    c.request?.method !== 'GET' ||
    c.request.url !== url ||
    Object.keys(c.request).length !== 2
  )
    throw invalidSourceRecord;
  const a = select(await ctx.readCapture(c.name), id)
  const siteAddress = site(a)
  const latitude = a.lat,
    longitude = a.lng
  const types = {
    single_family: 'SingleFamily',
    townhouse: 'Townhouse',
    multi_family: 'MultipleFamily',
    manufactured: 'ManufacturedHome',
    apartment: 'Apartment',
    condo: 'Condominium',
    coop: 'Cooperative',
    land: 'LandParcel',
  }
  const fields = {
    parcel_identifier: a.parcel_apn,
    property_type: types[a.property_type],
    property_legal_description_text: null,
  }
  if (!Object.hasOwn(types, a.property_type)) throw Error('Unsupported property type')
  if (a.property_type !== 'land') fields.property_usage_type = 'Residential'
  // The snapshot also uses 1900 for vacant parcels. Do not treat it as a known year.
  if (a.year_built !== null && a.year_built !== 1900) {
    if (!/^[12]\d{3}$/.test(a.year_built) || Number(a.year_built) > 2026)
      throw Error('Invalid construction year')
    fields.property_structure_built_year = Number(a.year_built)
  }
  if (a.sqft !== null) {
    if (!/^[1-9]\d+$/.test(a.sqft)) throw Error('Invalid living area')
    fields.livable_floor_area = String(a.sqft)
  }
  const { property, entity, link } = writer(ctx, c)
  await property(
    fields,
    siteAddress,
    {
      latitude,
      longitude,
      lot: null,
      block: null,
      section: null,
      range: null,
      township: null,
    },
    'RealEstateDataset.com Tulare County CA 2026-12 (CC BY-NC 4.0)',
    url,
  )

  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.parcel_apn }),
  )
  if (a.lot_sqft !== null) {
    if (!Number.isSafeInteger(a.lot_sqft) || a.lot_sqft < 1) throw Error('Invalid lot area')
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_type: null,
        lot_length_feet: null,
        lot_width_feet: null,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
        lot_area_sqft: a.lot_sqft,
      }),
    )
  }
  // Room counts and amenity flags do not establish the required room finish.
  // Forced air specifies distribution, not a fuel or a central system.
  const heating = {
    electric: 'Electric',
    gas: 'Gas',
    heat_pump: 'HeatPump',
    baseboard: 'Baseboard',
    radiant: 'Radiant',
  }
  const heat = Object.hasOwn(heating, a.heating_type) ? heating[a.heating_type] : null
  if (heat || a.central_air === 'true') {
    await link(
      'property_has_utility',
      'property',
      await entity('utility', {
        public_utility_type: null,
        sewer_type: null,
        water_source_type: null,
        plumbing_system_type: null,
        plumbing_system_type_other_description: null,
        electrical_panel_capacity: null,
        electrical_wiring_type: null,
        hvac_condensing_unit_present: null,
        electrical_wiring_type_other_description: null,
        solar_panel_type: null,
        solar_panel_type_other_description: null,
        smart_home_features: null,
        smart_home_features_other_description: null,
        hvac_unit_condition: null,
        hvac_unit_issues: null,
        heating_system_type: heat,
        cooling_system_type: a.central_air === 'true' ? 'CentralAir' : null,
      }),
    )
  }
  if (a.last_sold_date) {
    const sale = { ownership_transfer_date: a.last_sold_date }
    if (a.last_sold_price !== null) sale.purchase_price_amount = a.last_sold_price
    await link('property_has_sales_history', 'property', await entity('sales_history', sale))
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
