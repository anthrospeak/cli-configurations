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
      /^02(?:0[1-9]|[1-6]\d|70)_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/.test(
        id,
      ),
    'Expected a Bergen PAMS PIN',
  )
  const [district, block, lot, qual = ''] = id.split('_')
  return { district, block, lot, qual }
}
function site(line, municipality) {
  let text = clean(line).toUpperCase().replace(/\./g, '')
  const unit = text.match(
    /\s+(?:#\s*|(?:APT|UNIT|SUITE|STE)\s+#?)([A-Z0-9-]+)$/,
  )
  if (unit) text = text.slice(0, unit.index)
  const match = text.match(/^([1-9]\d*[A-Z]?(?:-[1-9]\d*[A-Z]?)?)\s+(.+)$/)
  ensure(
    match &&
      !/\b(?:UNKNOWN|TBD|NONE|NULL|UNASSIGNED|UNAVAILABLE|UNDETERMINED|NO ADDRESS|NOT ASSIGNED|VACANT|UNNAMED|UNNUMBERED|UNDEFINED|MISSING|BLOCK|LOT|APT|UNIT|STE|SUITE|PO BOX|P O BOX|REDACTED)\b|[#&,/]/.test(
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
      !/^(?:UNKNOWN|NA|NONE|0+)$/.test(unit?.[1] || ''),
    'Invalid property address',
  )
  ensure(
    /^[A-Z][A-Z .'-]+$/.test(municipality) &&
      !/^(UNKNOWN|NONE|NA)$/.test(municipality),
    'Invalid district',
  )
  return {
    country_code: 'US',
    state_code: 'NJ',
    county_name: 'Bergen',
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

// County of Bergen, Department of Planning and Engineering. Parcel Viewer, PARCELS layer.
const url =
  'https://bchapeweb.co.bergen.nj.us/arcgis/rest/services/parcelviewer_MIL1/MapServer/1/query'
const query = (id) => ({
  url,
  method: 'GET',
  multiValueQueryString: {
    where: ["PAMS_PIN='" + id + "'"],
    returnGeometry: ['false'],
    outFields: ['*'],
    f: ['json'],
  },
})
function parcel(data, id) {
  const { district, block, lot, qual } = parts(id)
  ensure(
    !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Expected one Bergen feature',
  )
  const a = data.features[0].attributes
  ensure(
    a.PAMS_PIN === id &&
      a.PAMS_PIN_1 === id &&
      a.MUN === district &&
      (!clean(a.CCDD) || clean(a.CCDD) === district) &&
      a.BLOCK === block &&
      a.BLOCK_1 === block &&
      a.LOT === lot &&
      a.LOT_1 === lot &&
      clean(a.QCODE) === qual &&
      clean(a.QUAL) === qual,
    'Conflicting parcel identifiers',
  )
  const town = clean(a.TOWN).toUpperCase()
  ensure(
    !clean(a.TOWN_1) || clean(a.TOWN_1).toUpperCase() === town,
    'Conflicting municipalities',
  )
  const address = site(a.STREET, town)
  ensure(
    clean(a.STNUM) && clean(a.STNAME) && !clean(a.STNOTE),
    'Incomplete street fields',
  )
  const detail = site(
    [a.STNUM, a.STDIR, a.STNAME].filter(clean).join(' '),
    town,
  )
  const apt = clean(a.APT)
    .toUpperCase()
    .replace(/^(?:(?:APT|UNIT|STE|SUITE)\s+)?#?/, '')
  if (apt) {
    ensure(
      /^[A-Z0-9-]+$/.test(apt) && !/^(0+|UNKNOWN|NA|NONE|TBD)$/.test(apt),
      'Invalid APT',
    )
    for (const s of [address, detail]) {
      ensure(
        !s.unit_identifier || s.unit_identifier === apt,
        'Conflicting apartment numbers',
      )
      s.unit_identifier = apt
    }
  }
  ensure(
    JSON.stringify(address) === JSON.stringify(detail),
    'STREET and component address disagree',
  )
  const acreage = clean(a.ACRES).match(/^(\d+(?:\.\d+)?)\s*AC$/i)
  const acres = acreage ? Number(acreage[1]) : null
  let sale = null
  if (a.SALE_DATE || a.SALE_VAL) {
    const match = clean(a.SALE_DATE).match(
      /^(\d\d?)\/(\d\d?)\/((?:18|19|20)\d\d)$/,
    )
    ensure(
      match &&
        (a.SALE_VAL == null ||
          (Number.isSafeInteger(a.SALE_VAL) && a.SALE_VAL >= 0)),
      'Invalid reported sale',
    )
    sale = {
      ownership_transfer_date: date(
        match[3],
        match[1].padStart(2, '0'),
        match[2].padStart(2, '0'),
      ),
    }
    if (
      a.SALE_VAL > 1 &&
      !clean(a.ADDL_LOTS) &&
      !clean(a.ADDL_LOTS2) &&
      !clean(a.NOTES)
    )
      sale.purchase_price_amount = a.SALE_VAL
  }
  return { address, a, acres, sale }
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

  const id =
    caps[0]?.request.multiValueQueryString?.where?.[0]?.match(
      /^PAMS_PIN='([^']+)'$/,
    )?.[1]
  check('parcel', query(id))
  const { a, address, sale, acres } = parcel(
    JSON.parse(await readCapture('parcel')),
    id,
  )
  const names = ['parcel'],
    origin = names,
    cls = a.CLASS,
    built = Number(a.YEAR_BUILT),
    coords = {}
  ensure(!a.YEAR_BUILT || Number.isInteger(built), 'Invalid building year')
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
    property_type: 'LandParcel',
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

  if (clean(a.ZONING)) property.zoning = clean(a.ZONING)
  await emit('property', property, origin)
  await emit('location', location, origin)
  await emit('normalized_address', address, origin)
  // Build the file link from a validated capture request, never from unverified manifest metadata.
  const main = origin.at(-1),
    req = caps.find((c) => c.name === main).request
  const escape = (v) =>
    encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A')
  const original_url =
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, [v]]) => k + '=' + escape(v))
      .join('&')
  await emit('file', { name: 'Bergen parcel ' + id, original_url }, [main])

  await emit('parcel', { parcel_identifier: id }, origin)
  if (acres != null && acres !== 0) {
    ensure(Number.isFinite(acres) && acres > 0, 'Invalid acreage')
    await emit(
      'lot',
      {
        lot_size_acre: acres,
        lot_area_sqft: null,
        lot_type:
          acres > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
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
      },
      origin,
    )
  }

  if (sale) await emit('sales_history', sale, origin)
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
