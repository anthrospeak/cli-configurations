// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Extract one Loudoun PIN, normalize the situs and omit ambiguous sale amounts.
const url = 'https://realestatedataset.com/data/latest/county=51107.csv'
const header =
  'id,street,unit,city,state,zip,lat,lng,parcel_apn,county_fips,property_type,beds,baths,sqft,lot_sqft,year_built,heating_type,central_air,pool,garage,waterfront,fireplace,basement,last_sold_price,last_sold_date'
const valid = (id) => typeof id === 'string' && /^(?!0{12}$)\d{12}$/.test(id)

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
  if (fields.length !== keys.length)
    throw Error('Unexpected Loudoun CSV columns')
  return Object.fromEntries(keys.map((k, i) => [k, fields[i] || null]))
}

// The county file includes some mislabeled states and places. Accept only
// explicit, consistent place/ZIP pairs. Never fill either field from the other.
function supportedPlace(city, zip) {
  const places = {
    ASHBURN: ['20147', '20148'],
    LEESBURG: ['20175', '20176'],
    ALDIE: ['20105'],
    STERLING: ['20164', '20165', '20166'],
    CHANTILLY: ['20152', '20151'],
    PURCELLVILLE: ['20132', '20141'],
    LOVETTSVILLE: ['20180'],
    'ROUND HILL': ['20141'],
    HAMILTON: ['20158'],
    MIDDLEBURG: ['20117'],
    WATERFORD: ['20197'],
    BRAMBLETON: ['20148'],
    LANSDOWNE: ['20176'],
    BLUEMONT: ['20135'],
    'PAEONIAN SPRINGS': ['20129'],
    BROADLANDS: ['20148'],
    'GREAT FALLS': ['22066'],
    HILLSBORO: ['20132'],
    'SOUTH RIDING': ['20152'],
    DULLES: ['20166'],
    CENTREVILLE: ['20120'],
    'POTOMAC FALLS': ['20165'],
    UPPERVILLE: ['20184'],
    'STONE RIDGE': ['20105'],
    PARIS: ['20130'],
    KINCORA: ['20166'],
    ARCOLA: ['20166'],
  }
  return Object.hasOwn(places, city) && places[city].includes(zip)
}
function select(csv, id) {
  // Fail closed if the publisher rotates /latest or serves a partial file.
  if (
    !valid(id) ||
    csv.length !== 24067304 ||
    !csv.startsWith(header + '\n') ||
    !csv.endsWith('\n')
  )
    throw invalidSourceRecord;
  let a
  for (
    let pos = csv.indexOf(id);
    pos !== -1;
    pos = csv.indexOf(id, pos + id.length)
  ) {
    const line = csv.slice(
      csv.lastIndexOf('\n', pos) + 1,
      csv.indexOf('\n', pos),
    )
    const row = parse(line)
    if (row.parcel_apn?.trim() !== id) continue
    if (a || row.parcel_apn !== id) throw invalidSourceRecord;
    a = row
  }
  if (
    !a ||
    !/^stp_[a-z0-9]+$/i.test(a.id) ||
    a.county_fips !== '51107' ||
    a.state !== 'VA' ||
    !supportedPlace(clean(a.city), a.zip)
  )
    throw invalidSourceRecord;
  for (const k of [
    'lat',
    'lng',
    'lot_sqft',
    'sqft',
    'year_built',
    'last_sold_price',
  ]) {
    if (a[k] === null) continue
    if (
      !(/^(?:lat|lng)$/.test(k) ? /^-?\d+(?:\.\d+)?$/ : /^[1-9]\d*$/).test(a[k])
    )
      throw Error('Invalid ' + k)
    a[k] = Number(a[k])
    if (!Number.isFinite(a[k]) || Math.abs(a[k]) > Number.MAX_SAFE_INTEGER)
      throw Error('Invalid ' + k)
  }
  if (!(a.lat > 38.8 && a.lat < 39.35 && a.lng > -77.98 && a.lng < -77.29))
    throw Error('Inconsistent Loudoun coordinates')
  const d = a.last_sold_date
  if (d === null && a.last_sold_price === null) return a
  if (
    !/^\d{4}-\d\d-\d\d$/.test(d) ||
    d < '1800-01-01' ||
    ['1899-12-30', '1900-01-01', '1970-01-01'].includes(d) ||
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
  /\b(?:NO SITUS|REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pike Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Tpke Vis Vw Walk Way Xing'.split(
    ' ',
  )
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s)
function address(number, pre, name, type, post, unit, city, zip, state = 'VA') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:VA |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:VA |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  }
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)
  const separate = clean(a.unit)
  const unit = marker.exec(separate)?.[1] || separate
  if (inline && separate && inline[1] !== unit)
    throw invalidSourceRecord;
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw invalidSourceRecord;
  if (
    (a.property_type === 'condo' || !a.parcel_apn.endsWith('000')) &&
    !unit &&
    !inline
  )
    throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : ''
  const post =
    direction.test(words.at(-1)) && words.length > 2 ? words.pop() : ''
  const type = suffix(words.at(-1)) ? words.pop() : ''
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Loudoun',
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
    await link(
      'property_has_address',
      'property',
      await entity('normalized_address', site),
    )
    if (location)
      await link(
        'property_has_location',
        'property',
        await entity('location', location),
      )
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
  const id = /^parcel-(\d{12})$/.exec(c?.name)?.[1]
  if (
    extra.length ||
    !valid(id) ||
    c.type !== 'csv' ||
    c.path !== 'captures/' + c.name + '.csv' ||
    c.request?.method !== 'GET' ||
    c.request.url !== url ||
    Object.keys(c.request).length !== 2
  )
    throw invalidSourceRecord;
  const a = select(await ctx.readCapture(c.name), id)
  if (
    [
      ctx.input.captures.request_identifier,
      ctx.input.parcel?.parcel_identifier,
    ].some((x) => x != null && x !== id)
  )
    throw invalidSourceRecord;
  const site = siteOf(a)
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
  if (!Object.hasOwn(types, a.property_type))
    throw Error('Unsupported property type')
  if (a.property_type !== 'land') fields.property_usage_type = 'Residential'
  if (a.year_built !== null) {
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
    site,
    {
      latitude,
      longitude,
      lot: null,
      block: null,
      section: null,
      range: null,
      township: null,
    },
    'RealEstateDataset.com Loudoun County VA 2026-12 (CC BY-NC 4.0)',
    url,
  )

  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.parcel_apn }),
  )
  if (a.lot_sqft !== null) {
    if (!Number.isSafeInteger(a.lot_sqft) || a.lot_sqft < 1)
      throw Error('Invalid lot area')
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_type:
          a.lot_sqft > 10890
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
        lot_size_acre: Number((a.lot_sqft / 43560).toFixed(8)),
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
  const heat = Object.hasOwn(heating, a.heating_type)
    ? heating[a.heating_type]
    : null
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
    if (a.last_sold_price !== null)
      sale.purchase_price_amount = a.last_sold_price
    await link(
      'property_has_sales_history',
      'property',
      await entity('sales_history', sale),
    )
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
