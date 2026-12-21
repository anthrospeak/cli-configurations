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
      /^14(?:0[1-9]|[1-3][0-9])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected a Morris PAMS PIN',
  )
  const [district, block, lot, qual = ''] = id.split('_')
  return { district, block, lot, qual }
}
function site(line, municipality) {
  let text = clean(line).toUpperCase().replace(/\./g, '')
  const unit = text.match(
    /,?\s+(?:#\s*|(?:APT|UNIT|SUITE|STE)\s+#?)([A-Z0-9-]+)$/,
  )
  if (unit) text = text.slice(0, unit.index)
  const match = text.match(/^([1-9]\d*[A-Z]?(?:-[1-9]\d*[A-Z]?)?)\s+(.+)$/)
  ensure(
    match &&
      !/\b(?:UNKNOWN|UNK|TBD|NOT KNOWN|UNLISTED|NO DATA|NOT ON FILE|NO LOCATION|UNSPECIFIED|WITHHELD|NOT AVAILABLE|NOT PROVIDED|WITHHELD|NO SITUS|NOT APPLICABLE|NO STREET|NO NAME|UNDEVELOPED|TBA|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|BLOCK|LOT|APT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED|UNCONFIRMED|TO BE DETERMINED|PRIVATE ADDRESS)\b|[#&,/]/.test(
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
      /[A-Z]/.test(name) &&
      !/^(NA|N A|NOT AVAILABLE|NOT APPLICABLE|TBA|TEST|NO NAME)$/.test(name) &&
      !/^(?:UNKNOWN|NULL|TBD|NA|NONE|NULL|UNK|VACANT|MISSING|WITHHELD|REDACTED|0+)$/.test(unit?.[1] || ''),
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
    county_name: 'Morris',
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

// NJ Office of Information Technology, Office of GIS (NJOGIS). MOD-IV parcel composite, not survey data.
const url =
  'https://services2.arcgis.com/XVOqAjTOJ5P6ngMu/arcgis/rest/services/Parcels_Composite_NJ_WM/FeatureServer/0/query'
const query = (id) => ({
  method: 'GET',
  url,
  multiValueQueryString: {
    where: ["COUNTY='MORRIS' AND PAMS_PIN='" + id + "'"],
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
    'Expected one complete NJOGIS feature',
  )
  const { attributes: a, centroid } = data.features[0]
  ensure(
    typeof a.PROP_LOC === 'string' &&
      typeof a.MUN_NAME === 'string' &&
      a.COUNTY === 'MORRIS' &&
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
      centroid.x > -75.0 &&
      centroid.x < -74.2 &&
      centroid.y > 40.6 &&
      centroid.y < 41.2,
    'Invalid Morris centroid',
  )
  // Validate the district label, without using it to fill a missing city or address.
  const districts = {
    1401: 'BOONTON TOWN',
    1402: 'BOONTON TWP',
    1403: 'BUTLER BORO',
    1404: 'CHATHAM BORO',
    1405: 'CHATHAM TWP',
    1406: 'CHESTER BORO',
    1407: 'CHESTER TWP',
    1408: 'DENVILLE TWP',
    1409: 'DOVER TOWN',
    1410: 'EAST HANOVER TWP',
    1411: 'FLORHAM PARK BORO',
    1412: 'HANOVER TWP',
    1413: 'HARDING TWP',
    1414: 'JEFFERSON TWP',
    1415: 'KINNELON BORO',
    1416: 'LINCOLN PARK BORO',
    1417: 'MADISON BORO',
    1418: 'MENDHAM BORO',
    1419: 'MENDHAM TWP',
    1420: 'MINE HILL TWP',
    1421: 'MONTVILLE TWP',
    1422: 'MORRIS TWP',
    1423: 'MORRIS PLAINS BORO',
    1424: 'MORRISTOWN TOWN',
    1425: 'MOUNTAIN LAKES BORO',
    1426: 'MOUNT ARLINGTON BORO',
    1427: 'MOUNT OLIVE TWP',
    1428: 'NETCONG BORO',
    1429: 'PARSIPPANY TR HLS TWP',
    1430: 'LONG HILL TWP',
    1431: 'PEQUANNOCK TWP',
    1432: 'RANDOLPH TWP',
    1433: 'RIVERDALE BORO',
    1434: 'ROCKAWAY BORO',
    1435: 'ROCKAWAY TWP',
    1436: 'ROXBURY TWP',
    1437: 'VICTORY GARDENS BORO',
    1438: 'WASHINGTON TWP',
    1439: 'WHARTON BORO',
  }
  ensure(
    districts[district] === clean(a.MUN_NAME),
    'Inconsistent Morris municipality',
  )
  const address = site(a.PROP_LOC, clean(a.MUN_NAME))
  return { a, address, coords: { latitude: centroid.y, longitude: centroid.x } }
}

// The MOD-IV interval describes the tax roll. The parcel update date does not.
const metadata = { method: 'GET', url: url.replace(/query$/, 'metadata') }
function assessment(xml, a) {
  const periods = Array.from(
    xml.matchAll(
      /<dataExt>\s*<exDesc>mod-iv ground condition<\/exDesc>([\s\S]*?)<\/dataExt>/gi,
    ),
  )
  ensure(
    periods.length === 1 &&
      xml.includes(
        '<resTitle>Parcels and MOD-IV Composite of New Jersey, Web Mercator (3857)</resTitle>',
      ),
    'Unidentified MOD-IV release',
  )
  const interval = periods[0][1].match(
    /<tmBegin>(20\d\d)-01-01T00:00:00<\/tmBegin>\s*<tmEnd>\1-12-31T00:00:00<\/tmEnd>/,
  )
  const join = Array.from(
    xml.matchAll(
      /join to the MOD-IV data for the (20\d\d) tax year\.[^<]*<\/stepDesc>\s*<stepDateTm>(20\d\d)-/g,
    ),
  ).at(-1)
  ensure(
    interval &&
      join &&
      join[1] === interval[1] &&
      +join[2] === +interval[1] + 1 &&
      xml.includes(
        '<attrdef>LAST YEAR TAX: Net amount of tax for the year prior to the publication year',
      ),
    'Conflicting MOD-IV release years',
  )
  const year = +interval[1]
  const {
    LAND_VAL: land,
    IMPRVT_VAL: building,
    NET_VALUE: net,
    LAST_YR_TX: amount,
  } = a
  ensure(
    [land, building, net].every((x) => Number.isSafeInteger(x) && x >= 0) &&
      net <= land + building,
    'Invalid MOD-IV assessment',
  )
  const row = {
    tax_year: year,
    property_land_amount: land,
    property_building_amount: building,
    property_assessed_value_amount: land + building,
    property_taxable_value_amount: net,
    property_exemption_amount: land + building - net,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
  // Class 15 valuations can survive on the exempt list despite no tax due.
  if (/^15/.test(a.PROP_CLASS)) {
    delete row.property_taxable_value_amount
    delete row.property_exemption_amount
  }
  if (amount != null) {
    ensure(
      Number.isFinite(amount) &&
        amount >= 0 &&
        Math.abs(amount * 100 - Math.round(amount * 100)) < 0.00001,
      'Invalid MOD-IV net tax',
    )
    row.yearly_tax_amount = amount
  }
  return row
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
    /^COUNTY='MORRIS' AND PAMS_PIN='([^']+)'$/,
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
  check('roll', metadata)
  const tax = assessment(await readCapture('roll'), a)
  const names = ['parcel', 'roll'],
    origin = ['parcel'],
    cls = a.PROP_CLASS,
    built = a.YR_CONSTR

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
      name: 'Morris parcel ' + id,
      original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
    },
    origin,
  )

  await emit('tax', tax, names)
  await link('tax_has_file', 'tax', 'file')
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
  const other = new Set(["coverage"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }
  return mapPreparedRecord({ ...context, input })
}
