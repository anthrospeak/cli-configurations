// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Extract one Snohomish APN, normalize the situs and omit ambiguous sale amounts.
const url = 'https://realestatedataset.com/data/latest/county=53061.csv'
const header =
  'id,street,unit,city,state,zip,lat,lng,parcel_apn,county_fips,property_type,beds,baths,sqft,lot_sqft,year_built,heating_type,central_air,pool,garage,waterfront,fireplace,basement,last_sold_price,last_sold_date'
const valid = (id) => typeof id === 'string' && /^(?!0{14}$)\d{14}$/.test(id)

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
    throw Error('Unexpected Snohomish CSV columns')
  return Object.fromEntries(keys.map((k, i) => [k, fields[i] || null]))
}

// Require both components from the record. Reject misplaced rows even when
// the publisher supplies a Snohomish FIPS code.
function supportedPlace(city, zip) {
  const codes = {
    MARYSVILLE: /^9827[01]$/,
    'LAKE STEVENS': /^982(58|05)$/,
    BOTHELL: /^980(12|21|11)$/,
    EVERETT: /^9820[134568]$/,
    ARLINGTON: /^98223$/,
    SNOHOMISH: /^982(90|96)$/,
    EDMONDS: /^9802[06]$/,
    LYNNWOOD: /^980(87|36|37)$/,
    MONROE: /^98272$/,
    STANWOOD: /^98292$/,
    MUKILTEO: /^98275$/,
    'MOUNTLAKE TERRACE': /^98043$/,
    'MILL CREEK': /^98012$/,
    'GRANITE FALLS': /^98252$/,
    SULTAN: /^98294$/,
    'GOLD BAR': /^98251$/,
    BRIER: /^98036$/,
    DARRINGTON: /^98241$/,
    WOODINVILLE: /^9807[27]$/,
    TULALIP: /^98271$/,
    WOODWAY: /^98020$/,
    INDEX: /^98256$/,
    'HAT ISLAND': /^98206$/,
  }
  return Object.hasOwn(codes, city) && codes[city].test(zip)
}
function select(csv, id) {
  // Fail closed if the publisher rotates /latest or serves a partial file.
  if (
    !valid(id) ||
    csv.length !== 52119921 ||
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
    a.county_fips !== '53061' ||
    a.state !== 'WA' ||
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
  if (!(a.lat > 47.7 && a.lat < 48.36 && a.lng > -122.5 && a.lng < -120.85))
    throw Error('Inconsistent Snohomish coordinates')
  const d = a.last_sold_date
  if (d === null && a.last_sold_price === null) return a
  if (
    !/^\d{4}-\d\d-\d\d$/.test(d) ||
    d < '1800-01-01' ||
    d === '1899-12-30' ||
    d > '2026-06-03' ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw invalidSourceRecord;
  // The last two columns are integer USD and ISO date. Even a duplicate
  // without an APN can indicate that the consideration is shared.
  if (a.last_sold_price !== null) {
    const pair = ',' + a.last_sold_price + ',' + d + '\n'
    const first = csv.indexOf(pair)
    if (first < 0 || csv.indexOf(pair, first + 1) >= 0) a.last_sold_price = null
  }
  return a
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|PLACE|LN|LANE|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street),
    )
  const unit = clean(sub).replace(/^(?:# ?|UNIT |APT |STE |SUITE )/, '')
  const town = clean(city),
    postal = clean(zip)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /\b(N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE|LOT|BLDG|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(NO ADDRESS|NO SITE|NO SITUS|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNNAMED|UNAVAILABLE|NOT AVAILABLE|INVALID|REDACTED|WITHHELD|NO NAME|TBD|NONE|NULL|N A|NA|UNK|XXX+|VACANT|MULTIPLE|PENDING)\b/.test(
      [m[3], town, unit, m[6]].join(' '),
    ) ||
    (unit && m[6] && m[6] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    /^[-0]+$/.test(unit || m[6]) ||
    (town && !/^[A-Z][A-Z '-]+$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      COURT: 'Ct',
      PLACE: 'Pl',
      LANE: 'Ln',
    }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || m[6] || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Snohomish',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}

function siteOf(a) {
  return address(a.street, a.unit, a.city, a.zip)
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
  const id = /^parcel-(\d{14})$/.exec(c?.name)?.[1]
  if (
    ctx.input.captures.sourceUrl !== url ||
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
    'RealEstateDataset.com Snohomish County WA 2026-12 (CC BY-NC 4.0)',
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
