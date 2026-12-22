// NYS ITS Erie parcel centroid
const url =
  'https://nysgeohub.ny.gov/arcgis/rest/services/Parcels/NYS_Tax_Parcel_Centroid_Points/FeatureServer/0/query'
const fields =
  'COUNTY_NAME,MUNI_NAME,SWIS,SBL,SWIS_SBL_ID,SWIS_PRINT_KEY_ID,PRINT_KEY,PARCEL_ADDR,LOC_STREET,LOC_ST_NBR,LOC_UNIT,LOC_ZIP,CITYTOWN_NAME,CITYTOWN_SWIS,PROP_CLASS,ROLL_YR,YR_BLT,SQFT_LIVING,FRONT,DEPTH,ACRES,SQ_FT,LAND_AV,TOTAL_AV,FULL_MARKET_VAL,BOOK,PAGE,SCHOOL_NAME'
const valid = (id) => typeof id === 'string' && /^14\d{24}$/.test(id)

function query(id) {
  return {
    where: ["COUNTY_NAME='Erie' AND SWIS_SBL_ID='" + id + "'"],
    outFields: [fields],
    outSR: ['4326'],
    f: ['json'],
    resultRecordCount: ['2'],
  }
}
function exact(data, id) {
  if (data?.error || data?.exceededTransferLimit || !Array.isArray(data?.features)) return false
  const rows = data.features.map((row) => row?.attributes)
  return (
    valid(id) &&
    Array.isArray(rows) &&
    rows.length <= 1 &&
    rows.every(
      (a) =>
        a &&
        Object.keys(a).every((k) => fields.split(',').includes(k)) &&
        a.SWIS_SBL_ID === id &&
        a.COUNTY_NAME === 'Erie' &&
        a.SWIS === id.slice(0, 6) &&
        a.SBL === id.slice(6) &&
        a.SWIS_PRINT_KEY_ID === a.SWIS + a.PRINT_KEY,
    )
  )
}
const clean = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : '')
function address(number, street, town = null, zip = null, unit = null) {
  const n = clean(number),
    line = clean(street),
    muni = clean(town),
    postal = clean(zip),
    apt = clean(unit)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(n) ||
    !/^[-A-Z0-9 ']+$/.test(line) ||
    !/[A-Z]/.test(line) ||
    /^(?:\d+ |P O BOX )/.test(line) ||
    /\b(?:UNKNOWN|UNNAMED|NONE|VACANT|NULL|TBD|UNIT|APT|STE|SUITE|BLDG|FLOOR|PO BOX|UNASSIGNED|NO ADDRESS|NOT ASSIGNED)\b/.test(
      line + ' ' + muni,
    )
  )
    return null
  if (town !== null && !/^[A-Z][A-Z '-]*$/.test(muni)) return null
  if (zip != null && (typeof zip !== 'string' || (postal && !/^14\d{3}(-\d{4})?$/.test(postal))))
    return null
  if (
    unit != null &&
    (typeof unit !== 'string' || (apt && !/^(?!0+$)[A-Z0-9][A-Z0-9-]*$/.test(apt)))
  )
    return null
  // Some Buffalo feeds give only the street name. Never supply a missing suffix.
  const parts = line.split(' '),
    dir = (s) => /^(?:N|S|E|W|NW|NE|SW|SE)$/.test(s)
  const post = parts.length > 1 && dir(parts.at(-1)) ? parts.pop() : null
  const aliases = {
    AVENUE: 'Ave',
    STREET: 'St',
    ROAD: 'Rd',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    DRIVE: 'Dr',
    COURT: 'Ct',
    PLACE: 'Pl',
    PARKWAY: 'Pkwy',
    TERRACE: 'Ter',
  }
  const suffix =
    parts.length > 1
      ? aliases[parts.at(-1)] ||
        'St Ave Rd Ln Ct Dr Blvd Pl Pkwy Ter Way Cir Trl Path Plz Sq Hwy Walk Tpke Cv Cres'
          .split(' ')
          .find((x) => x.toUpperCase() === parts.at(-1))
      : null
  if (suffix) parts.pop()
  const pre = parts.length > 1 && dir(parts[0]) ? parts.shift() : null
  if (parts.some(dir) || !/[A-Z]/.test(parts.join(' '))) return null
  return {
    street_number: n,
    street_name: parts.join(' '),
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: apt || null,
    municipality_name: muni || null,
    city_name: null,
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.slice(6) || null,
    county_name: 'Erie',
    state_code: 'NY',
    country_code: 'US',
  }
}

function matches(req, expected, sourceUrl) {
  if (req?.url !== url || req.method !== 'GET' || Object.keys(req).length !== 3) return false
  const q = req.multiValueQueryString
  if (
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    !Object.entries(expected).every(
      ([k, v]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[0],
    )
  )
    return false
  const encode = (s) => encodeURIComponent(s).replace(/'/g, '%27').replace(/%20/g, '+')
  return (
    sourceUrl ===
    url +
      '?' +
      Object.entries(q)
        .map(([k, [v]]) => encode(k) + '=' + encode(v))
        .join('&')
  )
}

export async function handler(ctx) {
  const { input, block, reject, skip, retry, readCapture, writeJson, writeRelationship, map } = ctx
  const archive = input?.captures
  if (!Array.isArray(archive?.captures)) return block('UNSUPPORTED_ARCHIVE')
  const c = archive.captures[0]
  if (archive.captures.length !== 1 || c?.name !== 'record' || c.type !== 'json' || !c.request)
    return reject('INVALID_CAPTURE_SET')
  if (!input.capture_documents?.record) return block('EMBED_CAPTURES_REQUIRED')
  const raw = await readCapture('record')
  let data
  try {
    data = JSON.parse(raw)
  } catch {
    return reject('INVALID_JSON')
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return retry('TEMPORARY_SOURCE_ERROR')
  const q = c.request.multiValueQueryString
  const id = /^COUNTY_NAME='Erie' AND SWIS_SBL_ID='(14\d{24})'$/.exec(q?.where?.[0])?.[1]
  if (
    !valid(id) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id) ||
    !matches(c.request, query(id), archive.sourceUrl) ||
    !exact(data, id)
  )
    return reject('EVIDENCE_CONFLICT')
  if (!data.features.length) return skip('NO_SOURCE_RECORD')
  const result = verify(data, id)
  if (!result) return reject('INVALID_RECORD')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, obj, trace = {}, name = type, index = 0) {
    for (const [field, attr] of Object.entries(trace))
      if (obj[field] != null)
        map('record', ['features', 0, 'attributes', attr], { entity: name, field })
    await writeJson(name, obj)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.record,
  )
  await emit('file', {
    name: 'NYS ITS Erie parcel centroid ' + id,
    original_url: archive.sourceUrl,
  })
  await emit('normalized_address', result.site, {
    street_number: 'LOC_ST_NBR',
    street_name: 'LOC_STREET',
    street_suffix_type: 'LOC_STREET',
    municipality_name: 'MUNI_NAME',
    postal_code: 'LOC_ZIP',
    unit_identifier: 'LOC_UNIT',
  })
  for (const [field, axis] of [
    ['longitude', 'x'],
    ['latitude', 'y'],
  ])
    map('record', ['features', 0, 'geometry', axis], { entity: 'location', field })
  await publish(result, emit, link)
}
function property(id, code) {
  const result = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const usage = {
    1: 'Agricultural',
    2: 'Residential',
    4: 'Commercial',
    5: 'Recreational',
    7: 'Industrial',
  }[code?.[0]]
  if (usage) result.property_usage_type = usage
  return result
}
function location(key) {
  const parts =
    typeof key === 'string' && /^\d{1,3}(?:\.\d*)?-(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/.exec(key)
  if (!parts) return null
  return { section: null, township: null, range: null, block: parts[1], lot: parts[2] }
}
async function base({ prop, loc }, emit, link) {
  await emit('property', prop, {
    parcel_identifier: 'SWIS_SBL_ID',
    property_usage_type: 'PROP_CLASS',
    property_structure_built_year: 'YR_BLT',
    livable_floor_area: 'SQFT_LIVING',
  })
  await emit('location', loc, { block: 'PRINT_KEY', lot: 'PRINT_KEY' })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_file', 'property', 'file')
  await link('property_has_location', 'property', 'location')
}
function verify(data, id) {
  const { attributes: a, geometry: g } = data.features[0]
  if (
    data.geometryType !== 'esriGeometryPoint' ||
    data.spatialReference?.wkid !== 4326 ||
    !Number.isFinite(g?.x) ||
    !Number.isFinite(g.y) ||
    g.x <= -79.3 ||
    g.x >= -78.3 ||
    g.y <= 42.4 ||
    g.y >= 43.2 ||
    !clean(a.MUNI_NAME) ||
    !clean(a.CITYTOWN_NAME) ||
    typeof a.CITYTOWN_SWIS !== 'string' ||
    !/^14\d{4}$/.test(a.CITYTOWN_SWIS) ||
    a.CITYTOWN_SWIS.slice(0, 4) !== id.slice(0, 4) ||
    !Object.hasOwn(a, 'LOC_UNIT') ||
    !Object.hasOwn(a, 'LOC_ZIP')
  )
    return
  const site = address(a.LOC_ST_NBR, a.LOC_STREET, a.MUNI_NAME, a.LOC_ZIP, a.LOC_UNIT),
    loc = location(a.PRINT_KEY)
  const line = clean(a.LOC_ST_NBR) + ' ' + clean(a.LOC_STREET)
  if (
    !loc ||
    !site ||
    ![line, (line + ' ' + clean(a.LOC_UNIT)).trim()].includes(clean(a.PARCEL_ADDR))
  )
    return
  loc.latitude = g.y
  loc.longitude = g.x
  const prop = property(id, a.PROP_CLASS)
  const amounts = [a.LAND_AV, a.TOTAL_AV, a.FULL_MARKET_VAL]
  if (
    !Number.isInteger(a.ROLL_YR) ||
    a.ROLL_YR < 1900 ||
    a.ROLL_YR > new Date().getUTCFullYear() + 1 ||
    !amounts.every((v) => Number.isSafeInteger(v) && v >= 0) ||
    a.TOTAL_AV <= 0 ||
    a.LAND_AV > a.TOTAL_AV
  )
    return
  const tax = {
    tax_year: a.ROLL_YR,
    property_land_amount: a.LAND_AV,
    property_assessed_value_amount: a.TOTAL_AV,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  if (a.FULL_MARKET_VAL > 0) tax.property_market_value_amount = a.FULL_MARKET_VAL
  if (a.YR_BLT != null && a.YR_BLT !== 0) {
    if (!Number.isInteger(a.YR_BLT) || a.YR_BLT < 1600 || a.YR_BLT > a.ROLL_YR) return
    prop.property_structure_built_year = a.YR_BLT
  }
  if (a.SQFT_LIVING != null && a.SQFT_LIVING !== 0) {
    if (!Number.isSafeInteger(a.SQFT_LIVING) || a.SQFT_LIVING < 10) return
    prop.livable_floor_area = String(a.SQFT_LIVING)
  }
  if (
    ![a.FRONT, a.DEPTH, a.SQ_FT].every((n) => n == null || (Number.isSafeInteger(n) && n >= 0)) ||
    (a.ACRES != null && (!Number.isFinite(a.ACRES) || a.ACRES < 0))
  )
    return
  const size = a.ACRES || a.SQ_FT / 43560
  const lot =
    a.FRONT || a.DEPTH || size
      ? {
          lot_length_feet: a.FRONT || null,
          lot_width_feet: a.DEPTH || null,
          lot_area_sqft: a.SQ_FT || null,
          lot_size_acre: a.ACRES || null,
          lot_type: !size
            ? null
            : size > 0.25
              ? 'GreaterThanOneQuarterAcre'
              : 'LessThanOrEqualToOneQuarterAcre',
          landscaping_features: null,
          view: null,
          fencing_type: null,
          fence_height: null,
          fence_length: null,
          driveway_material: null,
          driveway_condition: null,
          lot_condition_issues: null,
        }
      : null
  return { prop, loc, site, tax, lot, a }
}
async function publish(result, emit, link) {
  const { a, lot, tax } = result
  await base(result, emit, link)
  await emit('parcel', { parcel_identifier: a.SWIS_SBL_ID }, { parcel_identifier: 'SWIS_SBL_ID' })
  await link('property_has_parcel', 'property', 'parcel')
  if (lot) {
    await emit('lot', lot, {
      lot_length_feet: 'FRONT',
      lot_width_feet: 'DEPTH',
      lot_area_sqft: 'SQ_FT',
      lot_size_acre: 'ACRES',
      lot_type: a.ACRES ? 'ACRES' : 'SQ_FT',
    })
    await link('property_has_lot', 'property', 'lot')
  }
  // Book and page identify the deed, not the transfer date or consideration.
  if ([a.BOOK, a.PAGE].every((n) => Number.isSafeInteger(n) && n > 0)) {
    await emit(
      'deed',
      { book: String(a.BOOK), page: String(a.PAGE) },
      { book: 'BOOK', page: 'PAGE' },
    )
    await link('deed_has_file', 'deed', 'file')
  }
  await emit('tax', tax, {
    tax_year: 'ROLL_YR',
    property_land_amount: 'LAND_AV',
    property_assessed_value_amount: 'TOTAL_AV',
    property_market_value_amount: 'FULL_MARKET_VAL',
  })
  await link('property_has_tax', 'property', 'tax')
  let index = 0
  for (const [kind, field] of [
    ['County', 'COUNTY_NAME'],
    ['Municipal', 'CITYTOWN_NAME'],
    ['School District', 'SCHOOL_NAME'],
  ]) {
    if (!clean(a[field])) continue
    const name = 'tax_jurisdiction_' + index++
    await emit(
      'tax_jurisdiction',
      { jurisdiction_type: kind, jurisdiction_name: a[field] },
      { jurisdiction_name: field },
      name,
    )
    await link('tax_has_tax_jurisdiction', 'tax', name)
  }
}
