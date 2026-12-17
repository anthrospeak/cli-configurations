const suffixes = {
  Road: 'Rd',
  Street: 'St',
  Court: 'Ct',
  Avenue: 'Ave',
  Circle: 'Cir',
  Drive: 'Dr',
  Boulevard: 'Blvd',
  Lane: 'Ln',
  Trail: 'Trl',
  Way: 'Way',
  Place: 'Pl',
  Terrace: 'Ter',
  Parkway: 'Pkwy',
  Highway: 'Hwy',
  Cove: 'Cv',
  Point: 'Pt',
  Bend: 'Bnd',
  Trace: 'Trce',
  Pass: 'Pass',
  Walk: 'Walk',
  Path: 'Path',
  Run: 'Run',
  Crossing: 'Xing',
  Square: 'Sq',
  Loop: 'Loop',
}
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function street(number, line, city, state, zip, plus) {
  const words = clean(line).split(' ')
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const post = dir(words.at(-1)) ? words.pop() : null
  const suffix = Object.entries(suffixes).find(([a, b]) => [clean(a), clean(b)].includes(words.at(-1)))
  if (!suffix || !number || !city || !/^\d{5}$/.test(zip))
    throw Error('Incomplete address or unsupported suffix')
  words.pop()
  const pre = dir(words[0]) ? words.shift() : null
  if (!words.length || words.some(dir) || words.some((w) => /^(UNIT|APT|STE|SUITE|#)/.test(w)))
    throw Error('Ambiguous street or unit')
  return {
    street_number: String(number),
    street_name: words.join(' '),
    street_suffix_type: suffix[1],
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    city_name: clean(city),
    state_code: clean(state),
    country_code: 'US',
    postal_code: String(zip),
    plus_four_postal_code: /^\d{4}$/.test(plus) ? String(plus) : null,
    unit_identifier: null,
    route_number: null,
  }
}
function situs(a) {
  if (
    clean(a.UNIT_NO) ||
    clean(a.UNIT_TYPE) ||
    a.STATE !== 'GA' ||
    clean(a.SITEADDRESS).replace(/,/g, '') !==
      clean([a.ADDRESS_NUMBER, a.FULL_STREET_NAME, a.CITY, 'GA', a.ZIP].join(' '))
  )
    throw Error('Situs conflict or unsupported unit')
  return {
    ...street(a.ADDRESS_NUMBER, a.FULL_STREET_NAME, a.CITY, a.STATE, a.ZIP, a.ZIP_EXTENSION),
    county_name: 'DeKalb',
  }
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const requests = {}
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function entity(type, name, value, source) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
  }
  for (const c of input.captures.captures) {
    const key = c.name.startsWith('issue-') ? 'issue' : c.name
    if (requests[key]) throw Error('Duplicate source')
    requests[key] = c.request
    await writeJson('source_http_request_' + key, c.request)
    const doc = input.capture_documents?.[c.name]
    if (doc) await link('source_http_request_has_source_document', 'source_http_request_' + key, doc)
  }
  const id = /^PARCELID='(\d\d \d{3} \d\d \d{3})'$/.exec(
    requests.situs.multiValueQueryString.where[0],
  )?.[1]
  if (!id) throw Error('Missing parcel filter')
  async function rows(key, field) {
    const data = JSON.parse(await readCapture(key))
    if (
      !Array.isArray(data.features) ||
      data.error ||
      data.exceededTransferLimit ||
      data.features.some((f) => f.attributes[field] !== id) ||
      requests[key].multiValueQueryString.where[0] !== field + "='" + id + "'"
    )
      throw Error('Incomplete or conflicting ' + key)
    return data.features.map((f) => f.attributes)
  }
  const [a, ...others] = await rows('situs', 'PARCELID')
  if (!a || others.length) throw Error('Expected one DeKalb parcel')
  const address = situs(a)
  await entity('normalized_address', 'normalized_address', address, 'situs')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: a.PRPRTYDSCRP || null,
    subdivision: a.CNVYNAME || null,
    zoning: a.ZONING || null,
  }
  if (/^R\d/.test(a.CLASSDSCRP)) property.property_usage_type = 'Residential'
  if (/^[12]\d{3}$/.test(a.RESYRBLT)) property.property_structure_built_year = String(a.RESYRBLT)
  await entity('property', 'property', property, 'situs')
  await link('property_has_address', 'property', 'normalized_address')
  await entity(
    'location',
    'location',
    {
      latitude: a.Lat,
      longitude: a.Longitude,
      block: a.LEGAL_BLOCK_NUMBER || null,
      lot: a.LEGAL_LOT_NUMBER?.replace(/^LOT\s+/i, '') || null,
      township: null,
      range: null,
      section: null,
    },
    'situs',
  )
  await link('property_has_location', 'property', 'location')
  async function file(key, label) {
    const req = requests[key]
    const url =
      req.url +
      '?' +
      Object.entries(req.multiValueQueryString)
        .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27').replace(/[*]/g, '%2A'))
        .join('&')
    await entity('file', 'file_' + key, { name: 'DeKalb County ' + label, original_url: url }, key)
    await link('property_has_file', 'property', 'file_' + key)
  }
  let years = 0
  for (let year = 2021; year <= 2025; year++) {
    const key = 'roll' + year
    const [r, ...more] = await rows(key, 'ParcelID')
    if (!r) continue
    if (more.length || String(r.TAXYR) !== String(year)) throw Error('Ambiguous tax year')
    const value = {
      tax_year: year,
      property_building_amount: r.BLDG_VALUE ?? null,
      property_land_amount: r.LAND_VALUE ?? null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (r.ASSESSED_VALUE != null) value.property_assessed_value_amount = r.ASSESSED_VALUE
    if (r.APPRAISED_VALUE != null) value.property_market_value_amount = r.APPRAISED_VALUE
    const name = 'tax_' + year
    await entity('tax', name, value, key)
    await link('property_has_tax', 'property', name)
    await file(key, year + ' assessment roll')
    years++
    await link('tax_has_file', name, 'file_' + key)
  }
  if (!years) throw Error('Missing DeKalb assessments')
  await entity(
    'tax_authority',
    'tax_authority',
    {
      authority_name: 'DeKalb County',
      authority_category: 'County',
      authority_account_identifier: null,
    },
    'situs',
  )
  await link('property_has_tax_authority', 'property', 'tax_authority')
}
