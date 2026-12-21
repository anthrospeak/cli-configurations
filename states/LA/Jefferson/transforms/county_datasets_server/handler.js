const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:NOT AVAILABLE|NO SITUS|UNDETERMINED|UNDEFINED|UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO STREET|NO NAME|N\/?A|NOT APPLICABLE|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
function address(line, city = null, zip = null, unit = null, county = true, allowBare = false) {
  const text = clean(line).replaceAll('.', '')
  const marker = /(?: (?:APT |UNIT |STE |SUITE |# ?)|#)([0-9A-Z-]+)$/
  const inline = marker.exec(text)?.[1]
  unit = clean(unit).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '') || null
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  const parts = text.replace(marker, '').split(' '),
    number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const pre = parts.length > 2 ? dir(parts[0]) : null
  if (pre) parts.shift()
  const post = parts.length > 2 ? dir(parts.at(-1)) : null
  if (post) parts.pop()
  const aliases = {
    ROAD: 'Rd',
    STREET: 'St',
    AVENUE: 'Ave',
    DRIVE: 'Dr',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    HIGHWAY: 'Hwy',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    AV: 'Ave',
  }
  const suffix =
    aliases[parts.at(-1)] ||
    'Rd St Ave Dr Ln Blvd Hwy Ct Cir Pl Ter Pkwy Trl Trce Way Loop Cv Sq Park Pt Run Xing Pass Walk Path Bnd Plz Aly Row Rdg Gln Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (!suffix &&
      !(allowBare && parts.length === 1 && /^[A-Z]{3,}$/.test(name)) &&
      !/^RUE [A-Z]+$/.test(name)) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(text) ||
    parts.some((s) => /^(N|S|E|W|NE|NW|SE|SW|BLDG|APT|UNIT|STE|SUITE|FLOOR)$/.test(s)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit))) ||
    (city !== null && (bad.test(city) || !/^[A-Z][A-Z '-]+$/.test(city))) ||
    (zip !== null && !/^\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: 'LA',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    ...(county ? { county_name: 'Jefferson' } : {}),
    country_code: 'US',
  }
}

// RealEstateDataset.com U.S. Property Records, 2026-12, CC BY-NC 4.0.
// https://creativecommons.org/licenses/by-nc/4.0/ — normalized linked records.
// The public mirror indexes a subset. It supplies at most one lagged last sale.
const url = 'https://datasets-server.huggingface.co/filter'
const dataset = 'realestatedataset/us-property-records'
const parcel = (id) => {
  if (typeof id !== 'string' || !/^\d{10}$/.test(id) || /^0+$/.test(id))
    throw invalidSourceRecord;
  return '"parcel_apn"=' + String.fromCharCode(39) + id + "'"
}
const query = (clause, n) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: [`"county_fips"='22051' AND ${clause}`],
  length: [String(n)],
})
const sameSale = (a) =>
  query(`"last_sold_date"='${a.last_sold_date}' AND "last_sold_price"=${a.last_sold_price}`, 0)
function valid(data) {
  if (
    data.error ||
    !Array.isArray(data.rows) ||
    !Number.isSafeInteger(data.num_rows_total) ||
    data.num_rows_total < 1 ||
    (data.dataset != null && data.dataset !== dataset) ||
    (data.config != null && data.config !== 'default') ||
    (data.split != null && data.split !== 'train')
  )
    throw Error('Missing or inconsistent dataset result')
}
function count(data) {
  valid(data)
  if (data.rows.length) throw invalidSourceRecord;
  return data.num_rows_total
}
function select(data, id) {
  valid(data)
  const result = data.rows[0],
    a = result?.row
  if (
    data.num_rows_total !== 1 ||
    data.rows.length !== 1 ||
    result.truncated_cells?.length !== 0 ||
    a?.county_fips !== '22051' ||
    a.state !== 'LA' ||
    a.parcel_apn !== id ||
    !/^stp_[A-Za-z0-9]+$/.test(a.id) ||
    !Object.hasOwn(a, 'unit') ||
    (a.unit !== null && typeof a.unit !== 'string') ||
    typeof a.city !== 'string' ||
    typeof a.street !== 'string' ||
    typeof a.zip !== 'string' ||
    !/^700(?:0[1-6]|3[67]|5[368]|6[25]|67|72|94)$/.test(a.zip) ||
    ![
      'METAIRIE',
      'BRIDGE CITY',
      'WESTWEGO',
      'WAGGAMAN',
      'AVONDALE',
      'MARRERO',
      'KENNER',
      'HARAHAN',
      'GRETNA',
      'RIVER RIDGE',
      'HARVEY',
      'TERRYTOWN',
      'GRAND ISLE',
      'JEFFERSON',
      'ELMWOOD',
      'LAFITTE',
      'JEAN LAFITTE',
      'BARATARIA',
      'CROWN POINT',
      'TIMBERLANE',
    ].includes(clean(a.city)) ||
    !Number.isFinite(a.lat) ||
    !Number.isFinite(a.lng) ||
    a.lat < 29.15 ||
    a.lat > 30.12 ||
    a.lng < -90.48 ||
    a.lng > -89.84
  )
    throw invalidSourceRecord;
  parcel(id)
  const site = address(a.street, clean(a.city), a.zip, a.unit, true, true)
  if (a.property_type === 'condo' && !site.unit_identifier) throw invalidSourceRecord;
  const d = a.last_sold_date,
    p = a.last_sold_price
  if (d === null && p === null) {
    return { a, site }
  }
  if (
    typeof d !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(d) ||
    d < '1800-01-01' ||
    d > '2026-06-03' ||
    ['1900-01-01', '1899-12-30'].includes(d) ||
    new Date(d).toISOString().slice(0, 10) !== d ||
    (p !== null && (!Number.isSafeInteger(p) || p < 1000))
  )
    throw invalidSourceRecord;
  return { a, site }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const record = JSON.parse(readCaptureBytes('record').toString())
  const id = record.rows?.[0]?.row?.parcel_apn
  const { a, site } = select(record, id)
  const priced = a.last_sold_price !== null
  if (captures.length !== (priced ? 2 : 1)) throw invalidSourceRecord;
  async function verify(key, expected) {
    const req = captures.find((c) => c.name === key)?.request,
      q = req?.multiValueQueryString
    if (
      req?.url !== url ||
      req.method !== 'GET' ||
      req.body != null ||
      !q ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(
        ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
      )
    )
      throw Error('Unexpected snapshot query')
    const name = 'source_http_request_' + key
    await writeJson(name, req)
    await link('source_http_request_has_source_document', name, input.capture_documents[key])
  }
  const where = query(parcel(id), 2)
  await verify('record', where)
  let unique = false
  if (priced) {
    await verify('count', sameSale(a))
    unique = count(JSON.parse(readCaptureBytes('count').toString())) === 1
  }
  async function emit(type, obj, edge) {
    await writeJson(type, obj)
    await link(type + '_has_source_http_request', type, 'source_http_request_record')
    if (edge) await link('property_has_' + edge, 'property', type)
  }
  const types = {
    single_family: 'SingleFamily',
    townhouse: 'Townhouse',
    multi_family: 'MultipleFamily',
    condo: 'Condominium',
    apartment: 'Apartment',
    manufactured: 'ManufacturedHousing',
    coop: 'Cooperative',
    land: 'LandParcel',
  }
  if (!Object.hasOwn(types, a.property_type)) throw Error('Unsupported type')
  const fields = {
    property_type: types[a.property_type],
    parcel_identifier: a.parcel_apn,
    property_legal_description_text: null,
  }
  if (a.property_type !== 'land') fields.property_usage_type = 'Residential'
  if (a.year_built !== null) {
    if (!Number.isInteger(a.year_built) || a.year_built < 1700 || a.year_built > 2026)
      throw Error('Invalid year')
    fields.property_structure_built_year = a.year_built
  }
  if (a.sqft !== null) {
    if (!Number.isSafeInteger(a.sqft) || a.sqft < 10) throw Error('Invalid living area')
    fields.livable_floor_area = String(a.sqft)
  }
  await emit('property', fields)
  await emit('normalized_address', site, 'address')
  await emit(
    'location',
    {
      township: null,
      range: null,
      section: null,
      block: null,
      lot: null,
      latitude: a.lat,
      longitude: a.lng,
    },
    'location',
  )
  const original_url =
    url +
    '?' +
    Object.entries(where)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27'))
      .join('&')
  await emit(
    'file',
    { name: 'RealEstateDataset.com Jefferson 2026-12 (CC BY-NC 4.0)', original_url },
    'file',
  )
  if (a.last_sold_date !== null) {
    const sale = { ownership_transfer_date: a.last_sold_date }
    if (unique) sale.purchase_price_amount = a.last_sold_price
    await emit('sales_history', sale, 'sales_history')
    if (priced)
      await link(
        'sales_history_has_source_http_request',
        'sales_history',
        'source_http_request_count',
      )
  }
  await emit('parcel', { parcel_identifier: a.parcel_apn }, 'parcel')
  if (a.lot_sqft !== null) {
    if (!Number.isSafeInteger(a.lot_sqft) || a.lot_sqft < 1) throw Error('Invalid lot')
    await emit(
      'lot',
      {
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
        lot_type:
          a.lot_sqft > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      },
      'lot',
    )
  }
  // Forced air does not imply central heat. Counts or amenity flags do not establish room finish.
  const typesOfHeat = {
    gas: 'Gas',
    heat_pump: 'HeatPump',
    electric: 'Electric',
    radiant: 'Radiant',
    baseboard: 'Baseboard',
  }
  const heat = Object.hasOwn(typesOfHeat, a.heating_type) ? typesOfHeat[a.heating_type] : null
  if (heat || a.central_air === true)
    await emit(
      'utility',
      {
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
        cooling_system_type: a.central_air === true ? 'CentralAir' : null,
      },
      'utility',
    )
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
