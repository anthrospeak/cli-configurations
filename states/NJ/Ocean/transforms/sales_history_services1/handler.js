function ensure(condition, message) {
  if (!condition) throw Error(message)
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parts(id) {
  ensure(
    typeof id === 'string' &&
      /^15(?:0[1-9]|[12]\d|3[0-3])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected an Ocean County PAMS PIN',
  )
  const [district, block, lot, qual = ''] = id.split('_')
  return { district, block, lot, qual }
}
function site(line, municipality) {
  let text = clean(line).toUpperCase().replace(/\./g, '')
  const unit = text.match(
    /,?\s+(?:#\s*|(?:APT|APARTMENT|UNIT|SUITE|STE)\s+#?)([A-Z0-9-]+)$/,
  )
  if (unit) text = text.slice(0, unit.index)
  const match = text.match(/^([1-9]\d*[A-Z]?(?:-[1-9]\d*[A-Z]?)?)\s+(.+)$/)
  ensure(
    match &&
      !/\b(?:UNKNOWN|UNK|TBD|NOT AVAILABLE|NOT PROVIDED|NOT KNOWN|UNLISTED|NO LOCATION|NOT ON FILE|NOT LISTED|UNSPECIFIED|UNIDENTIFIED|TEMPORARY|TEST|N A|NA|WITHHELD|NO SITUS|NOT APPLICABLE|NO STREET|NO NAME|UNDEVELOPED|TBA|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|ADDRESS PENDING|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|BLOCK|LOT|APT|APARTMENT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED)\b|[#&,/]/.test(
        text,
      ),
    'Missing or ambiguous property location',
  )
  const tokens = match[2].split(' ')
  const dirs = {
    NORTH: 'N',
    SOUTH: 'S',
    WEST: 'W',
    EAST: 'E',
    N: 'N',
    S: 'S',
    E: 'E',
    W: 'W',
    NW: 'NW',
    NE: 'NE',
    SE: 'SE',
    SW: 'SW',
  }
  const suffix = {
    ST: 'St',
    STREET: 'St',
    RD: 'Rd',
    ROAD: 'Rd',
    AVE: 'Ave',
    AV: 'Ave',
    AVENUE: 'Ave',
    LA: 'Ln',
    LN: 'Ln',
    LANE: 'Ln',
    DR: 'Dr',
    DRIVE: 'Dr',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    PL: 'Pl',
    PLACE: 'Pl',
    MEWS: 'Mews',
    TER: 'Ter',
    TERRACE: 'Ter',
    CT: 'Ct',
    COURT: 'Ct',
    WAY: 'Way',
    HIGHWAY: 'Hwy',
    HWY: 'Hwy',
    PKWY: 'Pkwy',
    PLAZA: 'Plz',
    PLZ: 'Plz',
    TRL: 'Trl',
    OVAL: 'Oval',
  }
  const post =
    tokens.length > 2 && dirs[tokens.at(-1)] ? dirs[tokens.pop()] : null
  const end =
    tokens.length > 1 && suffix[tokens.at(-1)] ? suffix[tokens.pop()] : null
  const pre = tokens.length > 1 && dirs[tokens[0]] ? dirs[tokens.shift()] : null
  const name = tokens.join(' ')
  ensure(
    /^[A-Z0-9' -]+$/.test(name) &&
      (/[A-Z]/.test(name) || (end && /^[1-9]\d*$/.test(name))) &&
      !/^(?:E|W|N|S|NE|NW|SE|SW|NORTH|SOUTH|EAST|WEST)$/.test(name) &&
      !Object.hasOwn(suffix, name) &&
      !/\b(?:ST|AVE|RD|BLVD|DR|CT|LN|WAY)\s+\d/.test(name) &&
      !/^(?:UNKNOWN|NULL|TBD|NA|NONE|UNK|REDACTED|UNASSIGNED|TBA|MISSING|UNDEFINED|0+|-+)$/.test(
        unit?.[1] || '',
      ),
    'Invalid property address',
  )
  ensure(
    /^[A-Z][A-Z .'-]+$/.test(municipality) &&
      !/^(UNKNOWN|NONE|NULL|TBD|NA)$/.test(municipality),
    'Invalid district',
  )
  return {
    country_code: 'US',
    state_code: 'NJ',
    county_name: 'Ocean',
    municipality_name: municipality,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: match[1],
    street_name: name,
    street_suffix_type: end,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}

// Rutgers University, Center for Urban Policy Research. Reject dissolved parcels.
// NJ Office of Information Technology, Office of GIS (NJOGIS). MOD-IV parcel composite, not survey data.
const url =
  'https://services1.arcgis.com/ze0XBzU1FXj94DJq/arcgis/rest/services/RU_Cnty_PM4_gdb/FeatureServer/4/query'
const query = (id) => ({
  method: 'GET',
  url,
  multiValueQueryString: {
    where: ["COUNTY='OCEAN' AND PAMS_PIN='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['false'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  },
})
function parcel(data, id) {
  const { district, block, lot, qual } = parts(id)
  ensure(
    !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Expected one complete Rutgers Ocean feature',
  )
  const { attributes: a, centroid } = data.features[0]
  ensure(
    typeof a.PROP_LOC === 'string' &&
      typeof a.MUN_NAME === 'string' &&
      a.COUNTY === 'OCEAN' &&
      a.Cnty_Cd === '15' &&
      a.Cnty_Cln === 'Ocean' &&
      a.Prcl_Cnt === 1 &&
      a.PAMS_PIN_Old === id &&
      a.PAMS_PIN === id &&
      a.GIS_PIN === id &&
      a.PIN_NODUP === id &&
      a.PCL_MUN === district &&
      a.CD_CODE === district &&
      a.PCLBLOCK === block &&
      a.PCLLOT === lot &&
      clean(a.PCLQCODE) === qual,
    'Inconsistent MOD-IV join',
  )
  ensure(
    data.spatialReference?.wkid === 4326 &&
      Number.isFinite(centroid?.x) &&
      Number.isFinite(centroid.y) &&
      centroid.x > -74.9 &&
      centroid.x < -73.9 &&
      centroid.y > 39.4 &&
      centroid.y < 40.2,
    'Invalid Ocean centroid',
  )
  // Validate the district label, without using it to fill a missing city or address.
  const districts = {
    1501: 'BARNEGAT TWP',
    1502: 'BARNEGAT LIGHT BORO',
    1503: 'BAY HEAD BORO',
    1504: 'BEACH HAVEN BORO',
    1505: 'BEACHWOOD BORO',
    1506: 'BERKELEY TWP',
    1507: 'BRICK TWP',
    1508: 'TOMS RIVER TWP',
    1509: 'EAGLESWOOD TWP',
    1510: 'HARVEY CEDARS BORO',
    1511: 'ISLAND HEIGHTS BORO',
    1512: 'JACKSON TWP',
    1513: 'LACEY TWP',
    1514: 'LAKEHURST BORO',
    1515: 'LAKEWOOD TWP',
    1516: 'LAVALLETTE BORO',
    1517: 'LITTLE EGG HARBOR TWP',
    1518: 'LONG BEACH TWP',
    1519: 'MANCHESTER TWP',
    1520: 'MANTOLOKING BORO',
    1521: 'OCEAN TWP',
    1522: 'OCEAN GATE BORO',
    1523: 'PINE BEACH BORO',
    1524: 'PLUMSTED TWP',
    1525: 'POINT PLEASANT BORO',
    1526: 'PT PLEASANT BEACH BORO',
    1527: 'SEASIDE HEIGHTS BORO',
    1528: 'SEASIDE PARK BORO',
    1529: 'SHIP BOTTOM BORO',
    1530: 'SOUTH TOMS RIVER BORO',
    1531: 'STAFFORD TWP',
    1532: 'SURF CITY BORO',
    1533: 'TUCKERTON BORO',
  }
  ensure(
    districts[district] === clean(a.MUN_NAME),
    'Inconsistent Ocean municipality',
  )
  const address = site(a.PROP_LOC, clean(a.MUN_NAME))
  if (/^C/.test(qual))
    ensure(address.unit_identifier, 'Missing condominium unit on situs')
  return { a, address, coords: { latitude: centroid.y, longitude: centroid.x } }
}

function date(y, m, d) {
  const value = y + '-' + m + '-' + d
  ensure(
    /^\d{4}-\d\d-\d\d$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().slice(0, 10) === value &&
      !['1900-01-01', '1970-01-01'].includes(value),
    'Invalid or sentinel deed date',
  )
  return value
}

// The same recorded reference can be stored with or without leading zeros.
// Count features only, never pull another parcel's facts. Preserve the original strings for output.
function coverage(a) {
  const variants = (value) => {
    const plain = /^\d+$/.test(value) ? value.replace(/^0+/, '') : value
    const forms = [plain]
    if (/^\d+$/.test(plain)) {
      for (let n = plain.length + 1; n <= 5; n++)
        forms.push(plain.padStart(n, '0'))
    }
    return '(' + forms.map((v) => "'" + v + "'").join(',') + ')'
  }
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [
        "COUNTY='OCEAN' AND DEED_BOOK IN " +
          variants(a.DEED_BOOK) +
          ' AND DEED_PAGE IN ' +
          variants(a.DEED_PAGE),
      ],
      returnCountOnly: ['true'],
      f: ['json'],
    },
  }
}
function checkCoverage(result, sale) {
  ensure(
    !result.error &&
      !result.exceededTransferLimit &&
      Number.isSafeInteger(result.count) &&
      result.count > 0,
    'Invalid deed coverage',
  )
  if (result.count !== 1) delete sale.purchase_price_amount
}
function transfer(a) {
  if (!a.DEED_DATE && !a.SALE_PRICE && !a.DEED_BOOK && !a.DEED_PAGE) return null
  const m =
    typeof a.DEED_DATE === 'string' && /^(\d\d)(\d\d)(\d\d)$/.exec(a.DEED_DATE)
  ensure(
    m &&
      typeof a.DEED_BOOK === 'string' &&
      /^[0-9A-Z]+$/.test(a.DEED_BOOK) &&
      typeof a.DEED_PAGE === 'string' &&
      /^[0-9A-Z]+$/.test(a.DEED_PAGE) &&
      !/^0+$/.test(a.DEED_BOOK) &&
      !/^0+$/.test(a.DEED_PAGE),
    'Missing or incomplete MOD-IV deed',
  )
  // MOD-IV stores only YYMMDD. Use the 100-year window ending in the parcel publication year.
  const year = new Date(a.PCL_PBDATE).getUTCFullYear()
  ensure(
    Number.isSafeInteger(a.PCL_PBDATE) &&
      a.PCL_PBDATE > 0 &&
      year >= 2000 &&
      year < 2100,
    'Missing parcel publication year',
  )
  const sale = {
    ownership_transfer_date: date(
      (+m[1] <= year % 100 ? 2000 : 1900) + Number(m[1]),
      m[2],
      m[3],
    ),
  }
  ensure(
    Date.parse(sale.ownership_transfer_date) <= a.PCL_PBDATE,
    'Deed after publication',
  )
  ensure(
    a.SALE_PRICE == null ||
      (Number.isSafeInteger(a.SALE_PRICE) && a.SALE_PRICE >= 0),
    'Invalid MOD-IV price',
  )
  if (
    a.SALE_PRICE > 1 &&
    Object.hasOwn(a, 'SALES_CODE') &&
    !clean(a.ADD_LOTS1) &&
    !clean(a.ADD_LOTS2) &&
    Object.hasOwn(a, 'ADD_LOTS1') &&
    Object.hasOwn(a, 'ADD_LOTS2') &&
    ['', 'A', 'F', 'Q'].includes(clean(a.SALES_CODE))
  )
    sale.purchase_price_amount = a.SALE_PRICE
  return sale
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
  function check(name, expected) {
    const req = caps.find((c) => c.name === name)?.request
    const q = req?.multiValueQueryString || {},
      wanted = expected.multiValueQueryString || {}
    ensure(
      req?.url === expected.url &&
        req.method === 'GET' &&
        Object.keys(q).length === Object.keys(wanted).length &&
        Object.keys(wanted).every(
          (k) => JSON.stringify(q[k]) === JSON.stringify(wanted[k]),
        ),
      'Wrong source request ' + name,
    )
  }
  async function emit(type, value, sources, key = type) {
    await writeJson(key, value)
    for (const source of sources)
      await link(
        type + '_has_source_http_request',
        key,
        'source_http_request_' + source,
      )
    if (!['property', 'deed'].includes(type))
      await link(
        'property_has_' + (type === 'normalized_address' ? 'address' : type),
        'property',
        key,
      )
  }

  const id = caps[0]?.request.multiValueQueryString?.where?.[0]?.match(
    /^COUNTY='OCEAN' AND PAMS_PIN='([^']+)'$/,
  )?.[1]
  check('parcel', query(id))
  const request = query(id)
  const queryString = Object.entries(request.multiValueQueryString)
    .map(
      ([key, [value]]) =>
        key +
        '=' +
        encodeURIComponent(value).replace(/'/g, '%27').replace(/%20/g, '+'),
    )
    .join('&')
  ensure(
    input.captures.sourceUrl === url + '?' + queryString,
    'Conflicting source URL',
  )
  const { a, address, coords } = parcel(
    JSON.parse(await readCapture('parcel')),
    id,
  )
  const names = ['parcel'],
    origin = ['parcel'],
    cls = a.PROP_CLASS,
    built = a.YR_CONSTR

  const sale = transfer(a)
  const evidence = ['parcel']
  if (sale?.purchase_price_amount) {
    check('coverage', coverage(a))
    checkCoverage(JSON.parse(await readCapture('coverage')), sale)
    evidence.push('coverage')
    names.push('coverage')
  }
  ensure(
    [input.captures.request_identifier, input.parcel?.parcel_identifier].every(
      (x) => x == null || x === id,
    ),
    'Conflicting parcel input',
  )
  ensure(
    caps.length === names.length &&
      names.every((n) => caps.some((c) => c.name === n)),
    'Missing or duplicate evidence',
  )
  for (const c of caps) {
    const key = 'source_http_request_' + c.name
    await writeJson(key, c.request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[c.name],
    )
  }
  const property = {
    parcel_identifier: id,
    property_type:
      address.unit_identifier && /^C/.test(parts(id).qual)
        ? 'Unit'
        : 'LandParcel',
    property_legal_description_text: null,
  }
  if (cls === '2') property.property_usage_type = 'Residential'
  if (cls === '1') property.build_status = 'VacantLand'
  if (cls === '4A') property.property_usage_type = 'Commercial'
  if (cls === '4B') property.property_usage_type = 'Industrial'
  if (built) {
    ensure(
      Number.isInteger(built) && built >= 1600 && built <= 2099,
      'Invalid construction year',
    )
    property.property_structure_built_year = built
    if (cls === '2') property.build_status = 'Improved'
  }
  if (cls === '4A' && a.IMPRVT_VAL > 0 && clean(a.BLDG_DESC))
    property.build_status = 'Improved'
  const location = {
    township: null,
    range: null,
    section: null,
    block: parts(id).block,
    lot: parts(id).lot,
    ...coords,
  }

  if (cls === '2' && Number.isInteger(a.DWELL) && a.DWELL > 0 && !a.COMM_DWELL)
    property.number_of_units = a.DWELL
  await emit('property', property, origin)
  await emit('location', location, origin)
  await emit('normalized_address', address, origin)
  await emit(
    'file',
    {
      name: 'Ocean parcel ' + id,
      original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
    },
    origin,
  )

  ensure(sale, 'No reported deed')
  await emit('sales_history', sale, evidence)
  await link('sales_history_has_file', 'sales_history', 'file')
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["roll"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }
  return mapPreparedRecord({ ...context, input })
}
