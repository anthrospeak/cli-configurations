const url =
  'https://services3.arcgis.com/3FL1kr7L4LvwA2Kb/arcgis/rest/services/Connecticut_CAMA_and_Parcel_Layer_2025/FeatureServer/0/query'
// Connecticut GIS Office, 2025 CAMA and Parcel layer. Census ACS26 county subdivisions under GEOID 09110.
const towns = {
  '01080': 'Andover',
  '02060': 'Avon',
  '04300': 'Berlin',
  '05910': 'Bloomfield',
  '06260': 'Bolton',
  12270: 'Canton',
  16400: 'Columbia',
  17800: 'Coventry',
  22070: 'East Granby',
  22630: 'East Hartford',
  24800: 'East Windsor',
  25360: 'Ellington',
  25990: 'Enfield',
  27600: 'Farmington',
  31240: 'Glastonbury',
  32640: 'Granby',
  37070: 'Hartford',
  37910: 'Hebron',
  44700: 'Manchester',
  44910: 'Mansfield',
  45820: 'Marlborough',
  50440: 'New Britain',
  52140: 'Newington',
  60120: 'Plainville',
  65370: 'Rocky Hill',
  68940: 'Simsbury',
  69220: 'Somers',
  71390: 'South Windsor',
  70550: 'Southington',
  72090: 'Stafford',
  74540: 'Suffield',
  76290: 'Tolland',
  78250: 'Vernon',
  82590: 'West Hartford',
  84900: 'Wethersfield',
  85950: 'Willington',
  87070: 'Windsor Locks',
  87000: 'Windsor',
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const bad =
  /\b(?:N\/A|NONE|NULL|UNASSIGNED|UNK|UNKNOWN|NA|VACANT|UNNAMED|VARIOUS|MULTIPLE|NOT AVAILABLE|NO ADDRESS|NO STREET|TBD|UNAVAILABLE|PENDING|UNDETERMINED|NOT ASSIGNED|NOT APPLICABLE|UNDEFINED|NO NAME|PO BOX|TEST)\b/
function address(line, place, postal, unit) {
  let street = clean(line),
    city = clean(place),
    zip = clean(postal),
    u = clean(unit)
  if (
    bad.test(street + ' ' + city + ' ' + u) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip && !/^06\d{3}(?:-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord
  const extra = street.match(
    / (?:APT\.? *#? *|UNIT *#? *|SUITE *#? *|STE *#? *|# *)([A-Z0-9-]+)$/,
  )
  if (extra) {
    if (u && u !== extra[1]) throw invalidSourceRecord
    u = extra[1]
    street = street.slice(0, -extra[0].length)
  }
  if (
    u &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(u) ||
      /^0+$|^(?:APT|UNIT|SUITE|REAR|STE)$/.test(u))
  )
    throw invalidSourceRecord
  const tokens = street.replace(/\./g, '').split(' '),
    number = tokens.shift()
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(tokens.at(-1)) ? tokens.pop() : null
  const suffix = {
    ST: 'St',
    STREET: 'St',
    RD: 'Rd',
    ROAD: 'Rd',
    AV: 'Ave',
    AVE: 'Ave',
    AVENUE: 'Ave',
    DR: 'Dr',
    DRIVE: 'Dr',
    LN: 'Ln',
    LANE: 'Ln',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    CT: 'Ct',
    COURT: 'Ct',
    PL: 'Pl',
    PLACE: 'Pl',
    TER: 'Ter',
    TERRACE: 'Ter',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    WAY: 'Way',
    PKWY: 'Pkwy',
    PARKWAY: 'Pkwy',
    HWY: 'Hwy',
    HIGHWAY: 'Hwy',
    TPKE: 'Tpke',
    TURNPIKE: 'Tpke',
    TRL: 'Trl',
    TRAIL: 'Trl',
    SQ: 'Sq',
    SQUARE: 'Sq',
    EXT: 'Ext',
    PATH: 'Path',
    PIKE: 'Pike',
  }[tokens.pop()]
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/^0*[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|FLOOR|BLDG|REAR|LOT|ST|RD|AVE|DR|LN|CT)\b/.test(
      name,
    )
  )
    throw invalidSourceRecord
  return {
    country_code: 'US',
    county_name: 'Capitol Planning Region',
    state_code: 'CT',
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: u || null,
    route_number: null,
  }
}

// CT GIS Office item 45cc26320c634f64a67f1b6c6afbd9d1 (CC0). Limit the response at the source.
const fields = [
  'OBJECTID', 'Town_Name', 'Location', 'CAMA_Link', 'Parcel_ID', 'Unit_Type',
  'Link', 'Collection_year', 'link_1', 'Location_1', 'Property_City', 'Property_Zip',
  'Appraised_Building', 'Land_Acres', 'Zone', 'State_Use_Description', 'EYB', 'AYB',
  'Living_Area', 'Number_of_Bedroom', 'Number_of_Baths', 'Number_of_Half_Baths',
  'Sale_Date', 'Prior_Sale_Date', 'Prior_Book_Page', 'COG', 'Full_Address',
]
function query(id) {
  if (
    typeof id !== 'string' ||
    !/^\d{5}-[A-Za-z0-9][A-Za-z0-9 .:_\/-]{0,89}$/.test(id) ||
    id !== id.trim() ||
    !towns[id.slice(0, 5)] ||
    /^0+$/.test(id.slice(6)) ||
    bad.test(clean(id.slice(6)))
  )
    throw invalidSourceRecord
  return {
    where: ["COG='Capitol Region' AND CAMA_Link='" + id + "'"],
    outFields: [fields.join(',')],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function date(value) {
  if (!clean(value)) return null
  const m = clean(value).match(
    /^(\d\d?)[\/-](\d\d?)[\/-](\d{4})(?: 12:00:00 AM)?$/,
  )
  if (!m) throw invalidSourceRecord
  const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (['1899-12-30', '1899-12-31', '1900-01-01', '1970-01-01'].includes(iso))
    return null
  if (
    iso < '1700' ||
    iso > '2025-12-31' ||
    !Number.isFinite(Date.parse(iso)) ||
    new Date(iso).toISOString().slice(0, 10) !== iso
  )
    throw invalidSourceRecord
  return iso
}
function parse(j, id) {
  if (
    !j || j.error ||
    j.exceededTransferLimit ||
    !Array.isArray(j.features) ||
    j.features.length !== 1
  )
    throw invalidSourceRecord
  const a = j.features[0]?.attributes
  if (
    !a || Object.keys(a).length !== fields.length ||
    !Array.isArray(j.fields) || j.fields.length !== fields.length ||
    !fields.every(key => Object.hasOwn(a, key) && j.fields.some(f => f?.name === key)) ||
    Object.keys(j.fieldAliases || {}).some(key => !fields.includes(key)) ||
    (a.Parcel_ID != null && typeof a.Parcel_ID !== 'string')
  )
    throw invalidSourceRecord
  if (
    a.COG !== 'Capitol Region' ||
    a.Town_Name !== towns[id.slice(0, 5)] ||
    a.CAMA_Link !== id ||
    a.link_1 !== id ||
    a.Link !== id.slice(6) ||
    (a.Town_Name === 'Hartford' && a.Parcel_ID !== a.Link) ||
    (a.Parcel_ID != null &&
      (!clean(a.Parcel_ID) ||
        bad.test(clean(a.Parcel_ID)) ||
        /^0+$/.test(clean(a.Parcel_ID)))) ||
    a.Collection_year !== '2025' ||
    !Number.isSafeInteger(a.OBJECTID) ||
    a.OBJECTID <= 0
  )
    throw invalidSourceRecord
  if (
    !clean(a.Property_City) ||
    clean(a.Property_City) !== clean(a.Town_Name) ||
    !clean(a.Property_Zip) ||
    clean(a.Full_Address) !==
      [a.Location_1, a.Property_City, a.Property_Zip, 'CT']
        .map(clean)
        .join(', ')
  )
    throw invalidSourceRecord
  // Vernon formats the number after the street. Keep the reported zero padding.
  function situs(text) {
    let line = clean(text)
    if (a.Town_Name === 'Vernon')
      line = line.replace(
        /^([A-Z][A-Z .'-]+) (0*[1-9]\d*)( UNIT .+)?$/,
        '$2 $1$3',
      )
    return address(line, a.Property_City, a.Property_Zip)
  }
  const site = situs(a.Location_1)
  if (
    clean(a.Location) &&
    JSON.stringify(situs(a.Location)) !== JSON.stringify(site)
  )
    throw invalidSourceRecord
  const use = clean(a.State_Use_Description),
    condo = /CONDO/.test(use)
  if ((condo || clean(a.Unit_Type)) && !site.unit_identifier)
    throw invalidSourceRecord
  const type = site.unit_identifier
    ? 'Unit'
    : a.AYB > 0 || a.Appraised_Building > 0
      ? 'Building'
      : /^VAC/.test(use)
        ? 'LandParcel'
        : null
  if (!type) throw invalidSourceRecord
  const prop = {
    parcel_identifier: a.Parcel_ID ?? a.CAMA_Link,
    property_type: type,
    property_legal_description_text: null,
  }
  if (condo) prop.ownership_estate_type = 'Condominium'
  const units = {
    'ONE FAMILY': 1,
    'SINGLE FAMILY': 1,
    'TWO FAMILY': 2,
    'THREE FAMILY': 3,
    'FOUR FAMILY': 4,
  }[use]
  if (units) prop.number_of_units = units
  if (
    /^RES CONDO/.test(use) ||
    units ||
    /^(APARTMENT|RESIDENTIAL|RES CONDO)$/.test(use)
  )
    prop.property_usage_type = 'Residential'
  if (clean(a.Zone) && !bad.test(clean(a.Zone))) prop.zoning = clean(a.Zone)
  for (const [k, y] of [
    ['property_structure_built_year', a.AYB],
    ['property_effective_built_year', a.EYB],
  ])
    if (Number.isInteger(y) && y >= 1600 && y <= 2025) prop[k] = y
  const sales = []
  for (const p of ['', 'Prior_']) {
    const iso = date(a[p + 'Sale_Date'])
    if (!iso) continue
    // This snapshot cannot establish how a price is allocated across parcels.
    if (sales.length && iso >= sales[0].iso)
      throw invalidSourceRecord
    const ref = p && clean(a.Prior_Book_Page).match(/^(\d+)[ \/-](\d+)$/)
    const deed =
      ref && +ref[1] && +ref[2] ? { book: ref[1], page: ref[2] } : null
    sales.push({ iso, deed })
  }
  return { a, site, prop, sales }
}

async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, obj, key = type) {
    await writeJson(key, obj)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_source',
    )
  }
  const req = caps[0].request
  const q = req.multiValueQueryString
  const where = q?.where?.[0]
  const id = typeof where === 'string' && where.match(/='([^']+)'$/)?.[1]
  const expected = query(id)
  if (
    req.method !== 'GET' || req.url !== url ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(k => JSON.stringify(q[k]) !== JSON.stringify(expected[k])) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord
  const raw = await readCapture('source')
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    throw invalidSourceRecord
  }
  const { a, site, prop, sales } = parse(data, id)
  await writeJson('source_http_request_source', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request_source',
    input.capture_documents.source,
  )
  await emit('property', prop)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    lot: null,
    block: null,
    section: null,
    township: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  const params = Object.entries(expected)
    .map(
      ([k, [v]]) =>
        k +
        '=' +
        encodeURIComponent(v).replace(/'/g, '%27').replace(/[*]/g, '%2A'),
    )
    .join('&')
  await emit('file', {
    name: 'Parcel ' + id + '.json',
    original_url: url + '?' + params,
  })
  await link('property_has_file', 'property', 'file')

  await emit('parcel', { parcel_identifier: prop.parcel_identifier })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = data.features[0].geometry?.rings
  if (data.spatialReference?.wkid !== 4326 || !Array.isArray(rings) || !rings.length)
    throw invalidSourceRecord
  if (rings.length === 1) {
    const ring = rings[0]
    if (
      !Array.isArray(ring) || ring.length < 4 ||
      ring.some(point => !Array.isArray(point) || point.length !== 2) ||
      String(ring[0]) !== String(ring.at(-1)) ||
      new Set(ring.map(String)).size < 3 ||
      ring.some(
        ([x, y]) =>
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x < -73 ||
          x > -72 ||
          y < 41.4 ||
          y > 42.1,
      )
    )
      throw invalidSourceRecord
    await emit('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  if (
    a.Land_Acres > 0 &&
    Number.isFinite(a.Land_Acres) &&
    prop.property_type !== 'Unit'
  ) {
    await emit('lot', {
      lot_size_acre: a.Land_Acres,
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  // Room counts and living area stay in evidence. Layout requires finish and exterior flags.
  for (const [i, s] of sales.entries()) {
    const key = 'sales_history_' + i
    await emit('sales_history', { ownership_transfer_date: s.iso }, key)
    await link('property_has_sales_history', 'property', key)
    if (s.deed) {
      await emit('deed', s.deed)
      await link('deed_has_file', 'deed', 'file')
      await link('sales_history_has_deed', key, 'deed')
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.length !== 1 || archive.captures[0]?.name !== 'source' ||
      !archive.captures[0].request)
    return context.reject('INVALID_CAPTURE_METADATA')

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
