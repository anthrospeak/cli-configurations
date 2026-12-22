// Preserve NYS ITS SWIS_SBL_ID verbatim, including local alphanumeric suffixes.
function key(id) {
  if (typeof id !== 'string' || !/^55\d{4}[A-Z0-9]{20}$/.test(id)) return null
  return { swis: id.slice(0, 6) }
}

const url =
  'https://nysgeohub.ny.gov/arcgis/rest/services/Parcels/NYS_Tax_Parcel_Centroid_Points/FeatureServer/0/query'
const fields = [
  'SWIS',
  'SWIS_SBL_ID',
  'SBL',
  'PRINT_KEY',
  'SWIS_PRINT_KEY_ID',
  'COUNTY_NAME',
  'MUNI_NAME',
  'PARCEL_ADDR',
  'LOC_ST_NBR',
  'LOC_STREET',
  'LOC_UNIT',
  'LOC_ZIP',
  'PROP_CLASS',
  'ROLL_YR',
  'LAND_AV',
  'TOTAL_AV',
  'FULL_MARKET_VAL',
  'ACRES',
  'FRONT',
  'DEPTH',
  'SQ_FT',
  'SQFT_LIVING',
  'YR_BLT',
  'DUP_GEO',
  'SCHOOL_NAME',
  'CITYTOWN_NAME',
]
function query(id) {
  return {
    f: ['json'],
    where: ["COUNTY_NAME='Westchester' AND SWIS_SBL_ID='" + id + "'"],
    outFields: [fields.join(',')],
    outSR: ['4326'],
    resultRecordCount: ['2'],
  }
}
function matches(data, id) {
  const a = data?.features?.[0]?.attributes
  const { swis } = key(id)
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    data.geometryType === 'esriGeometryPoint' &&
    data.spatialReference?.wkid === 4326 &&
    Array.isArray(data.fields) &&
    data.fields.every((f) => fields.includes(f?.name)) &&
    a?.SWIS_SBL_ID === id &&
    a.SWIS === swis &&
    a.SBL === id.slice(6) &&
    typeof a.PRINT_KEY === 'string' &&
    /^[A-Z0-9][A-Z0-9. -]{0,49}$/.test(a.PRINT_KEY) &&
    a.SWIS_PRINT_KEY_ID === swis + a.PRINT_KEY &&
    a.COUNTY_NAME === 'Westchester' &&
    Object.keys(a).every((k) => fields.includes(k)) &&
    fields.every((k) => Object.hasOwn(a, k))
  )
}

const invalid = Symbol()
function check(ok) {
  if (!ok) throw invalid
}
function clean(value) {
  check(value == null || typeof value === 'string')
  return (value || '').trim().replace(/\s+/g, ' ').toUpperCase()
}
function address(number, street, municipality, unit, postal) {
  const n = clean(number),
    town = clean(municipality),
    zip = clean(postal)
  const words = clean(street).split(' ')
  const dir = (s) => /^(N|S|E|W|NE|NW|SE|SW)$/.test(s)
  const post = words.length > 2 && dir(words.at(-1)) ? words.pop() : null
  const last = words.pop()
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
    CIRCLE: 'Cir',
    TRAIL: 'Trl',
  }
  const suffix =
    (Object.hasOwn(aliases, last) && aliases[last]) ||
    'St Ave Rd Ln Ct Dr Blvd Pl Pkwy Ter Way Cir Trl Path Plz Sq Hwy Walk Tpke Cv Cres Loop Hts Ext'
      .split(' ')
      .find((x) => x.toUpperCase() === last)
  const pre = words.length > 1 && dir(words[0]) ? words.shift() : null
  const name = words.join(' ')
  const missing =
    /\b(?:UNKNOWN|UNK|UNNAMED|UNASSIGNED|VACANT|NONE|NULL|TBD|TBA|NA|NO (?:ADDRESS|STREET|NAME)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|P ?O BOX)\b/
  check(
    /^[1-9]\d*[A-Z]?$/.test(n) &&
      suffix &&
      /^[A-Z0-9 '-]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !missing.test(name) &&
      !words.some(dir) &&
      !/\b(?:APT|STE|UNIT|SUITE|BLDG|FLR|FLOOR)\b/.test(name) &&
      /^[A-Z][A-Z '-]*(?:, (?:TOWN|CITY|VILLAGE))?$/.test(town) &&
      !missing.test(town),
  )
  const apt = clean(unit).replace(/^(?:APT |STE |UNIT |SUITE |# ?)/, '')
  check(
    !clean(unit) || (/^[A-Z0-9][A-Z0-9-]*$/.test(apt) && !/^0+$/.test(apt) && !missing.test(apt)),
  )
  check(!zip || (/^\d{5}(?:-?\d{4})?$/.test(zip) && !zip.startsWith('00000')))
  // GeoHub pads five-digit ZIPs with four zeros. The rolls omit postal fields.
  const extra = zip.slice(5).replace(/^-/, '')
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
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: extra && extra !== '0000' ? extra : null,
    county_name: 'Westchester',
    state_code: 'NY',
    country_code: 'US',
  }
}
function property(id, code) {
  check(['210', '220', '230', '311', '620'].includes(code))
  const result = {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type: {
      210: 'SingleFamily',
      220: '2Units',
      230: '3Units',
      311: 'VacantLand',
      620: 'LandParcel',
    }[code],
  }
  if (code.startsWith('2')) result.property_usage_type = 'Residential'
  return result
}
function assessment(year, land, total, market) {
  check(
    Number.isInteger(year) &&
      year >= 1900 &&
      year <= new Date().getUTCFullYear() + 1 &&
      Number.isSafeInteger(total) &&
      total > 0 &&
      Number.isSafeInteger(land) &&
      land >= 0 &&
      land <= total &&
      (market == null || (Number.isSafeInteger(market) && market >= 0)),
  )
  const tax = {
    tax_year: year,
    property_land_amount: land,
    property_assessed_value_amount: total,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  if (market > 0) tax.property_market_value_amount = market
  return tax
}
export async function handler({
  input,
  readCaptureBytes,
  writeJson,
  writeRelationship,
  reject,
  block,
}) {
  const archive = input?.captures
  if (!Array.isArray(archive?.captures)) return block('UNSUPPORTED_CAPTURE_FORMAT')
  const [cap] = archive.captures
  if (!cap) return reject('MISSING_CAPTURE')
  if (!input.capture_documents?.assessment) return block('EMBED_CAPTURES_REQUIRED')
  const req = cap.request,
    doc = input.capture_documents?.assessment
  if (
    archive.captures.length !== 1 ||
    cap.name !== 'assessment' ||
    cap.type !== 'json' ||
    cap.path !== 'captures/assessment.json' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    req.body != null ||
    Object.keys(req).some((k) => !['method', 'url', 'multiValueQueryString'].includes(k))
  )
    return reject('INVALID_CAPTURE_METADATA')
  let data
  try {
    data = JSON.parse(readCaptureBytes('assessment').toString())
  } catch {
    return reject('MALFORMED_ASSESSMENT')
  }
  const id = identifier(data)
  if (!key(id) || (archive.request_identifier != null && archive.request_identifier !== id))
    return reject('PARCEL_CONFLICT')
  const expected = query(id),
    q = req.multiValueQueryString
  if (
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    !Object.entries(expected).every(
      ([k, v]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[0],
    ) ||
    !matches(data, id)
  )
    return reject('INVALID_PARCEL_EVIDENCE')
  const encode = (v) => encodeURIComponent(v).replaceAll("'", '%27').replaceAll('%20', '+')
  const original_url =
    url +
    '?' +
    Object.entries(expected)
      .map(([k, v]) => encode(k) + '=' + encode(v[0]))
      .join('&')
  if (archive.sourceUrl !== original_url) return reject('SOURCE_URL_CONFLICT')
  // Finish evidence checks before the first write.
  let record
  try {
    record = read(data, id)
  } catch (error) {
    if (error === invalid) return reject('INVALID_ASSESSMENT_EVIDENCE')
    throw error
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const source = 'source_http_request_assessment'
  await writeJson(source, req)
  await link('source_http_request_has_source_document', source, doc)
  async function emit(type, name, entity, edge) {
    await writeJson(name, entity)
    await link(type + '_has_source_http_request', name, source)
    if (edge) await link('property_has_' + edge, 'property', name)
  }
  await emit('property', 'property', record.prop)
  await emit('normalized_address', 'normalized_address', record.site, 'address')
  await emit('file', 'file', { name: record.title + ' ' + id, original_url }, 'file')
  // Extract block and lot only for explicit numeric section-block-lot print keys.
  const parts = /^\d+(?:\.\d+)?-(\d+)-(\d+(?:\.\d+)?)$/.exec(record.print)
  await emit(
    'location',
    'location',
    {
      township: null,
      range: null,
      section: null,
      block: parts?.[1] ?? null,
      lot: parts?.[2] ?? null,
      ...record.point,
    },
    'location',
  )
  await publish(record, emit, link)
}

function identifier(data) {
  return data?.features?.[0]?.attributes?.SWIS_SBL_ID
}
function read(data, id) {
  const { attributes: a, geometry: g } = data.features[0]
  check(
    !a.DUP_GEO &&
      Number.isFinite(g?.x) &&
      Number.isFinite(g?.y) &&
      g.x > -74.1 &&
      g.x < -73.4 &&
      g.y > 40.8 &&
      g.y < 41.5,
  )
  check(a.PROP_CLASS !== '311' || (!a.YR_BLT && !a.SQFT_LIVING))
  const point = { longitude: g.x, latitude: g.y }
  const site = address(a.LOC_ST_NBR, a.LOC_STREET, a.MUNI_NAME, a.LOC_UNIT, a.LOC_ZIP)
  const line = site.street_number + ' ' + clean(a.LOC_STREET)
  check(
    clean(a.PARCEL_ADDR) === line ||
      (site.unit_identifier && clean(a.PARCEL_ADDR) === line + ' ' + clean(a.LOC_UNIT)),
  )
  const prop = property(id, a.PROP_CLASS)
  const tax = assessment(a.ROLL_YR, a.LAND_AV, a.TOTAL_AV, a.FULL_MARKET_VAL)
  if (a.YR_BLT) {
    check(Number.isInteger(a.YR_BLT) && a.YR_BLT >= 1600 && a.YR_BLT <= tax.tax_year)
    prop.property_structure_built_year = a.YR_BLT
  }
  if (a.SQFT_LIVING) {
    check(Number.isSafeInteger(a.SQFT_LIVING) && a.SQFT_LIVING >= 10)
    prop.livable_floor_area = String(a.SQFT_LIVING)
  }
  check(
    [a.FRONT, a.DEPTH, a.ACRES, a.SQ_FT].every((v) => v == null || (Number.isFinite(v) && v >= 0)),
  )
  check([a.FRONT, a.DEPTH].every((v) => v == null || Number.isSafeInteger(v)))
  const length = a.DEPTH || null,
    width = a.FRONT || null,
    acres = a.ACRES || null,
    area = (Number.isSafeInteger(a.SQ_FT) && a.SQ_FT) || null
  const size = acres || area / 43560
  const lot =
    length || width || size
      ? {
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
        }
      : null
  const town = clean(a.CITYTOWN_NAME),
    school = clean(a.SCHOOL_NAME)
  return {
    title: 'NYS ITS parcel centroid',
    point,
    print: a.PRINT_KEY,
    site,
    prop,
    tax,
    lot,
    town,
    school,
  }
}
async function publish({ prop, point, tax, lot, town, school }, emit, link) {
  await emit('parcel', 'parcel', { parcel_identifier: prop.parcel_identifier }, 'parcel')
  await emit('geometry', 'geometry', point)
  await link('parcel_has_geometry', 'parcel', 'geometry')
  if (lot) await emit('lot', 'lot', lot, 'lot')
  await emit('tax', 'tax', tax, 'tax')
  for (const [category, label] of [
    ['County', 'Westchester'],
    ['Municipal', town],
    ['School District', school],
  ]) {
    if (!label) continue
    const name = 'tax_jurisdiction_' + category.replace(' ', '_').toLowerCase()
    await emit('tax_jurisdiction', name, { jurisdiction_name: label, jurisdiction_type: category })
    await link('tax_has_tax_jurisdiction', 'tax', name)
  }
}
