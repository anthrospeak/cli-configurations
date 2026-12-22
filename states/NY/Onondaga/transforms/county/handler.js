const invalid = Symbol('invalid')
const temporary = Symbol('temporary')
function check(ok) {
  if (!ok) throw invalid
}
// SWIS + SBL is the statewide parcel key. Keep every zero.
function key(id) {
  check(typeof id === 'string' && /^31\d{24}$/.test(id), 'Invalid SWIS/SBL')
  return { swis: id.slice(0, 6), sbl: id.slice(6) }
}
const clean = (value) => {
  check(value == null || typeof value === 'string', 'Invalid address field type')
  return (value || '').trim().replace(/\s+/g, ' ').toUpperCase()
}
function address(number, street, municipality, unit, zip) {
  const n = clean(number),
    town = clean(municipality)
  const words = clean(street).split(' ')
  const aliases = {
    LA: 'Ln',
    AV: 'Ave',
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
  const dir = (s) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(s)
  const post = words.length > 2 && dir(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    aliases[last] ||
    'St Ave Rd Ln Ct Dr Blvd Pl Pkwy Ter Way Cir Trl Path Plz Sq Hwy Walk Tpke Cv Cres'
      .split(' ')
      .find((v) => v.toUpperCase() === last)
  const pre = words.length > 1 && dir(words[0]) ? words.shift() : null
  const name = words.join(' ')
  const missing =
    /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|VACANT|NONE|NULL|TBD|TBA|NA|NO (?:ADDRESS|STREET|NAME)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|PO BOX)\b/
  check(
    /^[1-9]\d*[A-Z]?$/.test(n) &&
      suffix &&
      /^[A-Z0-9 '-]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !missing.test(name) &&
      !words.some(dir) &&
      !/\b(?:APT|STE|UNIT|SUITE|BLDG|FLR|FLOOR)\b/.test(name) &&
      /^[A-Z][A-Z '-]*$/.test(town) &&
      !missing.test(town),
    'Missing or ambiguous physical address',
  )
  const apt = clean(unit).replace(/^(?:APT |STE |UNIT |SUITE |# ?)/, '')
  check(
    !clean(unit) || (/^[A-Z0-9][A-Z0-9-]*$/.test(apt) && !/^0+$/.test(apt) && !missing.test(apt)),
    'Invalid property unit',
  )
  const postal = clean(zip)
  check(!postal || /^13\d{3}(-\d{4})?$/.test(postal), 'Invalid property ZIP')
  return {
    street_number: n,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: apt || null,
    route_number: null,
    municipality_name: town,
    city_name: null,
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.slice(6) || null,
    county_name: 'Onondaga',
    state_code: 'NY',
    country_code: 'US',
  }
}
function assessment(year, land, total, market) {
  check(
    Number.isInteger(year) &&
      year >= 1900 &&
      year <= new Date().getUTCFullYear() + 1 &&
      [land, total, market].every((v) => Number.isSafeInteger(v) && v >= 0) &&
      land <= total &&
      total > 0 &&
      market > 0,
    'Invalid assessment',
  )
  return {
    tax_year: year,
    property_land_amount: land,
    property_assessed_value_amount: total,
    property_market_value_amount: market,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
}
// NYS ITS Geospatial Services. Each point carries its own assessment roll year.
const url =
  'https://nysgeohub.ny.gov/arcgis/rest/services/Parcels/NYS_Tax_Parcel_Centroid_Points/FeatureServer/0/query'
// Ask the publisher for only the fields used as evidence. Do not capture owner
// identities, mail addresses, exemption applications or unrelated columns.
const fields = [
  'ACRES',
  'CITYTOWN_NAME',
  'CITYTOWN_SWIS',
  'COUNTY_NAME',
  'DEPTH',
  'DUP_GEO',
  'FRONT',
  'FULL_MARKET_VAL',
  'LAND_AV',
  'LOC_STREET',
  'LOC_ST_NBR',
  'LOC_UNIT',
  'LOC_ZIP',
  'MUNI_NAME',
  'PARCEL_ADDR',
  'PRINT_KEY',
  'PROP_CLASS',
  'ROLL_YR',
  'SBL',
  'SCHOOL_CODE',
  'SCHOOL_NAME',
  'SQFT_LIVING',
  'SQ_FT',
  'SWIS',
  'SWIS_PRINT_KEY_ID',
  'SWIS_SBL_ID',
  'TOTAL_AV',
  'YR_BLT',
]
function query(id) {
  key(id)
  return {
    f: ['json'],
    where: ["COUNTY_NAME='Onondaga' AND SWIS_SBL_ID='" + id + "'"],
    outFields: [fields.join(',')],
    outSR: ['4326'],
    resultRecordCount: ['2'],
  }
}
function read(data, id) {
  const { swis, sbl } = key(id)
  check(
    !data.error &&
      !data.exceededTransferLimit &&
      Array.isArray(data.features) &&
      data.features.length === 1 &&
      data.features[0]?.attributes &&
      data.geometryType === 'esriGeometryPoint' &&
      data.spatialReference?.wkid === 4326,
    'Missing, ambiguous or incomplete centroid result',
  )
  const { attributes: a, geometry } = data.features[0]
  check(a && Object.keys(a).every((k) => fields.includes(k)), 'Unexpected assessment column')
  check(
    a.COUNTY_NAME === 'Onondaga' &&
      typeof a.CITYTOWN_NAME === 'string' &&
      clean(a.CITYTOWN_NAME) &&
      a.SWIS === swis &&
      typeof a.PRINT_KEY === 'string' &&
      /^\d{3}\.\d{0,3}-\d{2,4}-\d{2,3}\.\d{1,3}$/.test(a.PRINT_KEY) &&
      a.SWIS_PRINT_KEY_ID === swis + a.PRINT_KEY &&
      a.SBL === sbl &&
      a.SWIS_SBL_ID === id &&
      typeof a.CITYTOWN_SWIS === 'string' &&
      /^\d{6}$/.test(a.CITYTOWN_SWIS) &&
      a.CITYTOWN_SWIS.slice(0, 4) === swis.slice(0, 4) &&
      !a.DUP_GEO,
    'Conflicting parcel identity',
  )
  check(
    ['210', '220'].includes(a.PROP_CLASS) &&
      Object.hasOwn(a, 'LOC_UNIT') &&
      Object.hasOwn(a, 'LOC_ZIP'),
    'Expected residential parcel and physical location fields',
  )
  const site = address(a.LOC_ST_NBR, a.LOC_STREET, a.MUNI_NAME, a.LOC_UNIT, a.LOC_ZIP)
  const line = clean(a.LOC_ST_NBR) + ' ' + clean(a.LOC_STREET)
  const printed = clean(a.PARCEL_ADDR)
  check(
    printed === line || (site.unit_identifier && printed === line + ' ' + clean(a.LOC_UNIT)),
    'Conflicting parcel address or unit',
  )
  check(
    Number.isFinite(geometry?.x) &&
      Number.isFinite(geometry.y) &&
      geometry.x > -76.6 &&
      geometry.x < -75.8 &&
      geometry.y > 42.7 &&
      geometry.y < 43.4,
    'Invalid Onondaga centroid',
  )
  const tax = assessment(a.ROLL_YR, a.LAND_AV, a.TOTAL_AV, a.FULL_MARKET_VAL)
  return {
    site,
    rows: [
      {
        tax,
        town: a.CITYTOWN_NAME,
        code: a.CITYTOWN_SWIS,
        school: a.SCHOOL_NAME,
        district: a.SCHOOL_CODE,
      },
    ],
    a,
    geometry,
  }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  check(
    captures.length === 1 && captures[0].name === 'assessment',
    'Expected one assessment response',
  )
  check(
    captures[0].path === 'captures/assessment.json' && captures[0].type === 'json',
    'Unexpected capture type or path',
  )
  const req = captures[0].request,
    q = req.multiValueQueryString
  let data
  const bytes = readCaptureBytes('assessment')
  try {
    data = JSON.parse(bytes.toString())
  } catch {
    throw invalid
  }
  check(data && typeof data === 'object', 'Invalid assessment payload')
  if ([429, 502, 503, 504].includes(data.error?.code)) throw temporary
  const id = data.features?.[0]?.attributes?.SWIS_SBL_ID
  const selector = input.captures.request_identifier
  check(selector == null || selector === id, 'Conflicting requested parcel')
  const expected = query(id)
  check(
    Object.keys(req).every((k) => ['method', 'url', 'multiValueQueryString'].includes(k)) &&
      req.method === 'GET' &&
      req.url === url &&
      req.body == null &&
      q &&
      Object.keys(q).length === Object.keys(expected).length &&
      Object.entries(expected).every(
        ([k, v]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[0],
      ),
    'Unexpected assessment request or parcel',
  )
  const { site, rows, a, geometry } = read(data, id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const source = 'source_http_request_assessment'
  await writeJson(source, req)
  await link('source_http_request_has_source_document', source, input.capture_documents.assessment)
  async function emit(type, name, entity, edge) {
    await writeJson(name, entity)
    await link(type + '_has_source_http_request', name, source)
    if (edge) await link('property_has_' + edge, 'property', name)
  }
  const property = {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type: a.PROP_CLASS === '210' ? 'SingleFamily' : '2Units',
    property_usage_type: 'Residential',
  }
  if (a.YR_BLT) {
    check(
      Number.isInteger(a.YR_BLT) && a.YR_BLT >= 1600 && a.YR_BLT <= a.ROLL_YR,
      'Invalid year built',
    )
    property.property_structure_built_year = a.YR_BLT
  }
  if (a.SQFT_LIVING) {
    check(Number.isSafeInteger(a.SQFT_LIVING) && a.SQFT_LIVING >= 10, 'Invalid living area')
    property.livable_floor_area = String(a.SQFT_LIVING)
  }
  await emit('property', 'property', property)
  await emit('normalized_address', 'normalized_address', site, 'address')
  const original_url =
    url +
    '?' +
    Object.entries(expected)
      .map(
        ([k, v]) =>
          encodeURIComponent(k) +
          '=' +
          encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
      )
      .join('&')
      .replaceAll('%20', '+')
  check(input.captures.sourceUrl === original_url, 'Mismatched source URL')
  await emit('file', 'file', { name: 'NYS ITS parcel centroid ' + id, original_url }, 'file')
  const [, block, lot] = a.PRINT_KEY.split('-')
  const location = {
    township: null,
    range: null,
    section: null,
    block,
    lot,
  }
  location.latitude = geometry.y
  location.longitude = geometry.x
  await emit('location', 'location', location, 'location')
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'parcel')
  const length = a.FRONT || null,
    width = a.DEPTH || null
  const acres = a.ACRES || null
  const area = a.SQ_FT || null
  check(
    [length, width, area].every((v) => v == null || (Number.isSafeInteger(v) && v > 0)) &&
      (acres == null || (Number.isFinite(acres) && acres > 0)),
    'Invalid parcel measurements',
  )
  const size = acres || area / 43560
  if (length || width || size)
    await emit(
      'lot',
      'lot',
      {
        lot_length_feet: length,
        lot_width_feet: width,
        lot_area_sqft: area,
        lot_size_acre: acres,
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
      },
      'lot',
    )

  const authorities = new Map()
  for (const { tax, town, code, school, district } of rows) {
    const name = 'tax_' + tax.tax_year
    await emit('tax', name, tax, 'tax')

    for (const [category, label, account] of [
      ['County', 'Onondaga', null],
      ['Municipal', town, code],
      ['School District', school, district],
    ]) {
      if (!clean(label)) continue
      check(
        account == null || (typeof account === 'string' && /^\d{6}$/.test(account)),
        'Invalid tax district',
      )
      const entity = { jurisdiction_name: label, jurisdiction_type: category }
      const unique = JSON.stringify(entity)
      if (!authorities.has(unique)) {
        const target = 'tax_jurisdiction_' + authorities.size
        authorities.set(unique, target)
        await emit('tax_jurisdiction', target, entity, null)
      }
      await link('tax_has_tax_jurisdiction', name, authorities.get(unique))
    }
  }
}

export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (
    archive.captures.some((c) => !c?.name || !c.request) ||
    new Set(archive.captures.map((c) => c.name)).size !== archive.captures.length
  ) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  if (!context.input.capture_documents?.assessment) return context.block('EMBED_CAPTURES_REQUIRED')
  const pending = []
  try {
    await mapPreparedRecord({
      ...context,
      writeJson: (...args) => {
        pending.push(['writeJson', args])
      },
      writeRelationship: (...args) => {
        pending.push(['writeRelationship', args])
      },
    })
  } catch (error) {
    if (error === temporary) return context.retry('TEMPORARY_SERVICE_ERROR')
    if (error === invalid) return context.reject('INVALID_ASSESSMENT_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
