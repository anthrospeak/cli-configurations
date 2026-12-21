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
    throw invalidSourceRecord;
  const extra = street.match(
    / (?:APT\.? *#? *|UNIT *#? *|SUITE *#? *|STE *#? *|# *)([A-Z0-9-]+)$/,
  )
  if (extra) {
    if (u && u !== extra[1]) throw Error('Unit conflict')
    u = extra[1]
    street = street.slice(0, -extra[0].length)
  }
  if (
    u &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(u) ||
      /^0+$|^(?:APT|UNIT|SUITE|REAR|STE)$/.test(u))
  )
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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

function query(id) {
  if (
    typeof id !== 'string' ||
    !/^\d{5}-[A-Za-z0-9][A-Za-z0-9 .:_\/-]{0,89}$/.test(id) ||
    id !== id.trim() ||
    !towns[id.slice(0, 5)] ||
    /^0+$/.test(id.slice(6)) ||
    bad.test(clean(id.slice(6)))
  )
    throw invalidSourceRecord;
  return {
    where: ["COG='Capitol Region' AND CAMA_Link='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'], outSR: ['4326'],
    f: ['json'],
  }
}
function date(value) {
  if (!clean(value)) return null
  const m = clean(value).match(
    /^(\d\d?)[\/-](\d\d?)[\/-](\d{4})(?: 12:00:00 AM)?$/,
  )
  if (!m) throw Error('Incomplete sale date')
  const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (['1899-12-30', '1899-12-31', '1900-01-01', '1970-01-01'].includes(iso))
    return null
  if (
    iso < '1700' ||
    iso > '2025-12-31' ||
    !Number.isFinite(Date.parse(iso)) ||
    new Date(iso).toISOString().slice(0, 10) !== iso
  )
    throw invalidSourceRecord;
  return iso
}
function count(j) {
  if (
    j.error ||
    j.exceededTransferLimit ||
    !Number.isSafeInteger(j.count) ||
    j.count < 1
  )
    throw Error('Invalid allocation response')
  return j.count
}
// Test current and prior transfers across the reporting municipality. No other parcel data enters the output.
function allocation(a, iso, price, book) {
  if (price == null || price === 0 || price === 1) return null
  if (!Number.isSafeInteger(price) || price < 0)
    throw invalidSourceRecord;
  const [y, m, d] = iso.split('-'),
    dates = new Set()
  for (const month of [m, +m])
    for (const day of [d, +d])
      for (const sep of ['/', '-'])
        for (const time of ['', ' 12:00:00 AM'])
          dates.add("'" + month + sep + day + sep + y + time + "'")
  const parts = ['', 'Prior_'].map(
    (p) =>
      '(' +
      p +
      'Sale_Price=' +
      price +
      ' AND ' +
      p +
      'Sale_Date IN (' +
      [...dates].join(',') +
      '))',
  )
  if (book) parts.push("Prior_Book_Page='" + book + "'")
  return {
    where: ["Town_Name='" + a.Town_Name + "' AND (" + parts.join(' OR ') + ')'],
    returnCountOnly: ['true'],
    f: ['json'],
  }
}
function parse(j, id) {
  if (
    j.error ||
    j.exceededTransferLimit ||
    !Array.isArray(j.features) ||
    j.features.length !== 1
  )
    throw invalidSourceRecord;
  const a = j.features[0].attributes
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
    throw invalidSourceRecord;
  if (
    !clean(a.Property_City) ||
    clean(a.Property_City) !== clean(a.Town_Name) ||
    !clean(a.Property_Zip) ||
    clean(a.Full_Address) !==
      [a.Location_1, a.Property_City, a.Property_Zip, 'CT']
        .map(clean)
        .join(', ')
  )
    throw Error('Conflicting or incomplete CAMA address')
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
    throw invalidSourceRecord;
  const use = clean(a.State_Use_Description),
    condo = /CONDO/.test(use)
  if ((condo || clean(a.Unit_Type)) && !site.unit_identifier)
    throw invalidSourceRecord;
  const type = site.unit_identifier
    ? 'Unit'
    : a.AYB > 0 || a.Appraised_Building > 0
      ? 'Building'
      : /^VAC/.test(use)
        ? 'LandParcel'
        : null
  if (!type) throw Error('Missing property type')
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
    const iso = date(a[p + 'Sale_Date']),
      price = a[p + 'Sale_Price']
    if (!iso) continue
    const ref = p && clean(a.Prior_Book_Page).match(/^(\d+)[ \/-](\d+)$/)
    const deed =
      ref && +ref[1] && +ref[2] ? { book: ref[1], page: ref[2] } : null
    if (sales.length && iso > sales[0].iso)
      throw invalidSourceRecord;
    if (sales.length && iso === sales[0].iso) {
      if (price !== sales[0].price) throw invalidSourceRecord;
      sales.pop()
    }
    sales.push({
      iso,
      price,
      deed,
      filter: allocation(a, iso, price, deed ? ref[0] : null),
    })
  }
  if (!sales.length) throw noPublishedTransfer;
  return { a, site, prop, sales }
}

async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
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
  async function evidence(name, req) {
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
  }

  const used = new Set()
  async function read(name, expected) {
    const req = caps.find((c) => c.name === name)?.request,
      q = req?.multiValueQueryString
    if (
      !q ||
      req.method !== 'GET' ||
      req.url !== url ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(
        (k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]),
      )
    )
      throw Error('Conflicting source request')
    used.add(name)
    await evidence(name, req)
    return JSON.parse(await readCapture(name))
  }
  const id = caps
    .find((c) => c.name === 'source')
    ?.request.multiValueQueryString?.where?.[0]?.match(/='([^']+)'$/)?.[1]
  if (
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const { a, site, prop, sales } = parse(await read('source', query(id)), id)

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
  const params = Object.entries(query(id))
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

  for (const [i, s] of sales.entries()) {
    const value = { ownership_transfer_date: s.iso },
      key = 'sales_history_' + i,
      check = 'allocation' + i
    if (s.filter && count(await read(check, s.filter)) === 1)
      value.purchase_price_amount = s.price
    await emit('sales_history', value, key)
    if (i === 0) await link('property_has_sales_history', 'property', key)
    if (s.filter)
      await link(
        'sales_history_has_source_http_request',
        key,
        'source_http_request_' + check,
      )
    if (i === 0) await link('sales_history_has_file', key, 'file')
  }

  if (used.size !== caps.length) throw Error('Unexpected capture')
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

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
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
