// RealEstateDataset.com, U.S. Property Records 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/
// Extract one Lubbock APN, normalize the situs and omit ambiguous sale amounts.
const url = 'https://realestatedataset.com/data/latest/county=48303.csv'
const header =
  'id,street,unit,city,state,zip,lat,lng,parcel_apn,county_fips,property_type,beds,baths,sqft,lot_sqft,year_built,heating_type,central_air,pool,garage,waterfront,fireplace,basement,last_sold_price,last_sold_date'
const valid = (id) => typeof id === 'string' && /^R[1-9]\d{0,7}$/.test(id)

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
  if (fields.length !== keys.length) throw Error('Unexpected Lubbock CSV columns')
  return Object.fromEntries(keys.map((k, i) => [k, fields[i] || null]))
}

// Check the reported locality and ZIP together. Do not backfill from either.
function supportedPlace(city, zip) {
  if (city === 'LUBBOCK') return /^794(?:0[1347]|1[0-6]|2[34])$/.test(zip)
  const places = {
    ABERNATHY: '79311',
    SHALLOWATER: '79363',
    WOLFFORTH: '79382',
    SLATON: '79364',
    IDALOU: '79329',
    'RANSOM CANYON': '79366',
    'NEW DEAL': '79350',
  }
  return Object.hasOwn(places, city) && places[city] === zip
}
function select(csv, id) {
  // Fail closed if the publisher rotates /latest or serves a partial file.
  if (!valid(id) || csv.length !== 18568009 || !csv.startsWith(header + '\n') || !csv.endsWith('\n'))
    throw invalidSourceRecord;
  const upper = csv.toUpperCase()
  let a
  for (let pos = upper.indexOf(id); pos !== -1; pos = upper.indexOf(id, pos + id.length)) {
    const line = csv.slice(csv.lastIndexOf('\n', pos) + 1, csv.indexOf('\n', pos))
    const row = parse(line)
    if (clean(row.parcel_apn) !== id) continue
    pos = csv.indexOf('\n', pos) - id.length + 1
    if (a || row.parcel_apn !== id) throw invalidSourceRecord;
    a = row
  }
  if (
    !a ||
    !/^stp_[a-z0-9]+$/i.test(a.id) ||
    a.county_fips !== '48303' ||
    a.state !== 'TX' ||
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
    if (!Number.isFinite(a[k]) || Math.abs(a[k]) > Number.MAX_SAFE_INTEGER) throw Error('Invalid ' + k)
  }
  if (!(a.lat > 33.38 && a.lat < 33.84 && a.lng > -102.1 && a.lng < -101.55))
    throw Error('Inconsistent Lubbock coordinates')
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
  // The December Lubbock release reports no sale prices. No allocation evidence.
  if (a.last_sold_price !== null) throw Error('Unexpected price in Lubbock snapshot')
  return a
}
const clean = (v) => (v ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const placeholder =
  /\b(?:NONE|UNK|UNKNOWN|UNNAMED|UNASSIGNED|UNAVAILABLE|INVALID|VACANT|UNDEVELOPED|UNDETERMINED|TBD|TBA|TEST|PENDING|NULL|REDACTED|CONFIDENTIAL|MISSING|VARIOUS|MULTIPLE|UNLISTED|UNLOCATED|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|NO (?:NAME|SITE|ADDRESS|STREET)|NA|N A|X+)\b/
function site(line, city, zip, separate = '') {
  const text = clean(line).replace(/\.(?= |$)/g, '')
  const marker = /(?:^|,? )(?:# ?|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(text)?.[1]
  const other = clean(separate)
  const unit = /^(?:# ?|(?:UNIT|APT|STE|SUITE) #?)?([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(other)?.[1]
  if (
    (other && !unit) ||
    (inline && unit && inline !== unit) ||
    /^(?:0+|APT|UNIT|STE|SUITE)$/.test(unit || inline)
  )
    throw invalidSourceRecord;
  const street = text.replace(marker, '')
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:([NS][EW]?|[EW]|NORTH|SOUTH|EAST|WEST) )?([A-Z0-9][A-Z0-9 .'-]*?)(?: (ST|AVE|DR|RD|PL|LN|CT|CIR|BLVD|PKWY|TRL|WAY|HWY|LOOP|TER|CV|PASS|RUN|SQ))?(?: ([NS][EW]?|[EW]))?$/.exec(
      street,
    )
  if (
    !m ||
    /^9{5,}/.test(m[1]) ||
    [text, other, city].some((v) => placeholder.test(v.replaceAll('.', ''))) ||
    !/[A-Z]/.test(m[3]) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^79\d{3}(?:-\d{4})?$/.test(zip)
  )
    throw Error('Missing or invalid property address')
  const [, number, pre, name, type, post] = m
  const route = /^(?:CR|COUNTY ROAD|FM|US HWY|HWY|STATE HIGHWAY|SL|LOOP) ([1-9]\d*[A-Z]?)$/.exec(name)
  const avenue = /^(?:AVENUE|AVE) [A-Z]{1,2}$/.test(name)
  if (
    (!type && !route && !avenue) ||
    (!avenue &&
      /\b(?:UNIT|STE|SUITE|LOT|BLDG|APT|BOX|[NS][EW]?|[EW]|NORTH|SOUTH|EAST|WEST|ST|AVE|RD|DR|PL)\b/.test(
        name,
      ))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre?.length > 2 ? pre[0] : pre || null,
    street_name: name,
    street_suffix_type: type ? type[0] + type.slice(1).toLowerCase() : null,
    street_post_directional_text: post || null,
    unit_identifier: unit || inline || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    route_number: route?.[1] || null,
    state_code: 'TX',
    country_code: 'US',
    county_name: 'Lubbock',
  }
}

function siteOf(a) {
  const addr = site(a.street, clean(a.city), a.zip, a.unit)
  if (a.property_type === 'condo' && !addr.unit_identifier) throw Error('Missing condominium unit')
  return addr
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
    if (location) await link('property_has_location', 'property', await entity('location', location))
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
  const id = /^parcel-(r[1-9]\d{0,7})$/.exec(c?.name)?.[1]?.toUpperCase()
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
  if (!Object.hasOwn(types, a.property_type)) throw Error('Unsupported property type')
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
    'RealEstateDataset.com Lubbock County TX 2026-12 (CC BY-NC 4.0)',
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
