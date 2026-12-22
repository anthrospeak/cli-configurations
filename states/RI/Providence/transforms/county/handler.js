function exactRequest(req, base, query) {
  const actual = req?.multiValueQueryString
  return req?.method === 'GET' && req.url === base &&
    Object.keys(req).sort().join() === 'method,multiValueQueryString,url' &&
    Object.keys(actual || {}).length === Object.keys(query).length &&
    Object.keys(query).every(k => JSON.stringify(actual[k]) === JSON.stringify(query[k]))
}
const clean = v => typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : ''

function original(req) {
  return req.url + '?' + Object.entries(req.multiValueQueryString).map(([k, [v]]) =>
    encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&')
}


// Two City of Providence fiscal rolls. FY2024 is ODC-By 1.0 (xvti-7dtw).
const rolls = {
  fy2024: ['xvti-7dtw', 'city,zip_postal'],
  fy2026: ['p9dd-mw2m', 'class_descrip,land_value,bldg_value'],
}
function projected(year, rows, req) {
  const [table, extra] = rolls[year]
  const fields = 'tax_map,unit,civic,street,suffix,formated_address,total_assmt,total_exempt,total_taxes,' + extra
  const r = rows?.[0], id = r?.tax_map
  if (!Array.isArray(rows) || rows.length !== 1 || typeof id !== 'string' ||
      !/^\d{3}-\d{4}-0000$/.test(id) || id === '000-0000-0000' || r.unit !== '0000' ||
      !exactRequest(req, 'https://data.providenceri.gov/resource/' + table + '.json',
        {$select: [fields], tax_map: [id], $limit: ['2']}) ||
      Object.keys(r).some(k => !fields.split(',').includes(k))) return null
  return r
}
function sameSite(left, right) {
  return left.tax_map === right.tax_map && clean(left.city) === 'PROVIDENCE' &&
    ['civic', 'street', 'suffix', 'formated_address'].every(k => clean(left[k]) && clean(left[k]) === clean(right[k])) &&
    clean(left.formated_address) === [left.civic, left.street, left.suffix].map(clean).join(' ')
}

const suffixes = {ST: 'St', AVE: 'Ave', RD: 'Rd', LN: 'Ln', PL: 'Pl', DR: 'Dr', CT: 'Ct',
  BLVD: 'Blvd', TER: 'Ter', WAY: 'Way', CIR: 'Cir', SQ: 'Sq', PKWY: 'Pkwy', HWY: 'Hwy'}
function situs(line, city, zip) {
  const m = /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*) ([A-Z]+)$/.exec(clean(line))
  const z = /^(029\d\d)(?:-(\d{4}))?$/.exec(clean(zip))
  if (!m || !z || clean(city) !== 'PROVIDENCE' || !Object.hasOwn(suffixes, m[4]) ||
      !/[A-Z]/.test(m[3]) || /\b(UNIT|APT|SUITE|STE|BLDG|PO BOX|VACANT|UNKNOWN|NONE|UNNAMED|NULL|TBD|LOT|UNASSIGNED|N|S|E|W|NE|NW|SE|SW)\b/.test(m[3]))
    return null
  return {
    country_code: 'US', state_code: 'RI', county_name: 'Providence', city_name: clean(city),
    postal_code: z[1], plus_four_postal_code: z[2] || null, route_number: null,
    street_number: m[1], street_name: m[3], street_suffix_type: suffixes[m[4]],
    street_pre_directional_text: m[2] || null, street_post_directional_text: null, unit_identifier: null,
  }
}

function amount(v) {
  return typeof v === 'string' && /^\d{1,11}(?:\.\d{1,2})?$/.test(v) ? Number(v) : NaN
}
function assessment(r, year) {
  // The roll title and billing period specify fiscal year, not valuation calendar year.
  const tax = {
    tax_year: year, period_start_date: (year - 1) + '-07-01', period_end_date: year + '-06-30',
    property_assessed_value_amount: amount(r.total_assmt), yearly_tax_amount: amount(r.total_taxes),
    property_exemption_amount: amount(r.total_exempt), monthly_tax_amount: null,
    property_building_amount: year === 2026 ? amount(r.bldg_value) : null,
  }
  if (year === 2026) tax.property_land_amount = amount(r.land_value)
  if (Object.values(tax).some(Number.isNaN) || tax.property_exemption_amount > tax.property_assessed_value_amount ||
      (year === 2026 && Math.abs(tax.property_land_amount + tax.property_building_amount -
        tax.property_assessed_value_amount) > 0.001)) return null
  return tax
}

export async function handler({input, readCapture, map, writeJson, writeRelationship, block, reject, skip}) {
  const captures = input?.captures?.captures
  if (!Array.isArray(captures)) return block('UNSUPPORTED_ARCHIVE')
  if (captures.length !== 2) return reject('EXPECTED_TWO_ANNUAL_ROLLS')
  const assembly = input.captures.assembly
  if (assembly?.dataset !== 'assessments' || assembly.assembler !== 'rolls' || input.captures.sourceUrl != null ||
      !Array.isArray(assembly.sources) || assembly.sources.length !== 2) return reject('MISSING_ASSEMBLY_PROVENANCE')
  const rows = {}, requests = {}, taxes = {}
  for (const name of Object.keys(rolls)) {
    const cap = captures.find(c => c?.name === name)
    if (cap?.type !== 'json' || cap.path !== 'captures/' + name + '.json' || !input.capture_documents?.[name])
      return reject('MISSING_EMBEDDED_ROLL')
    let data
    try { data = JSON.parse(await readCapture(name)) } catch { return reject('INVALID_ROLL_JSON') }
    const row = projected(name, data, cap.request)
    if (!row || [input.parcel?.parcel_identifier, input.captures.request_identifier].some(v => v != null && v !== row.tax_map))
      return reject('PARCEL_OR_REQUEST_CONFLICT')
    const p = cap.provenance, src = assembly.sources.find(s => s?.source_id === name)
    if (assembly.record_key !== row.tax_map || p?.kind !== 'capture' || p.source_id !== name ||
        p.original_name !== 'assessment' || p.original_path !== 'captures/assessment.json' ||
        !src || !src.sha256 || p.input_sha256 !== src.sha256 || p.input_key !== src.key ||
        !exactRequest(p.original_request, cap.request.url, cap.request.multiValueQueryString))
      return reject('ASSEMBLY_PROVENANCE_CONFLICT')
    rows[name] = row
    requests[name] = cap.request
    taxes[name] = assessment(row, Number(name.slice(2)))
    if (!taxes[name]) return reject('INVALID_ANNUAL_AMOUNTS')
  }
  const a = rows.fy2024, b = rows.fy2026
  if (!sameSite(a, b)) return reject('SITUS_CONFLICT')
  const address = situs(a.formated_address, a.city, a.zip_postal)
  if (!address || address.street_number !== clean(a.civic) ||
      address.street_suffix_type.toUpperCase() !== clean(a.suffix)) return reject('UNRESOLVED_PROPERTY_ADDRESS')
  const type = clean(b.class_descrip)
  if (/CONDO/.test(type)) return skip('UNVERIFIED_UNIT')
  const vacant = /VACANT LAND/.test(type)
  if (vacant !== (taxes.fy2026.property_building_amount === 0)) return reject('UNRESOLVED_PROPERTY_TYPE')
  const property = {parcel_identifier: b.tax_map, property_type: vacant ? 'LandParcel' : 'Building',
    property_legal_description_text: null}
  if (/^(SINGLE FAMILY|2-5 FAMILY|RESIDENTIAL VACANT LAND|APT 6-10 UNITS|APT 11\+ UNITS)$/.test(type))
    property.property_usage_type = 'Residential'
  if (/^COMMERCIAL II?$/.test(type)) property.property_usage_type = 'Commercial'
  if (type === 'INDUSTRIAL') property.property_usage_type = 'Industrial'

  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_' + to})
  const location = {lot: b.tax_map.split('-')[1], block: null, section: null, township: null, range: null}
  for (const [field, source] of Object.entries({street_name: 'street', street_number: 'civic',
    street_suffix_type: 'suffix', city_name: 'city', postal_code: 'zip_postal'}))
    map('fy2024', [0, source], {entity: 'normalized_address', field})
  map('fy2026', [0, 'tax_map'], {entity: 'property', field: 'parcel_identifier'})
  map('fy2026', [0, 'tax_map'], {entity: 'location', field: 'lot'})
  map('fy2026', [0, vacant ? 'class_descrip' : 'bldg_value'], {entity: 'property', field: 'property_type'})
  if (property.property_usage_type) map('fy2026', [0, 'class_descrip'], {entity: 'property', field: 'property_usage_type'})

  await writeJson('property', property)
  await writeJson('location', location)
  await writeJson('normalized_address', address)
  await link('property_has_location', 'property', 'location')
  await link('property_has_address', 'property', 'normalized_address')
  for (const name of Object.keys(rolls)) {
    const suffix = name.slice(2)
    const request = 'source_http_request_' + suffix, tax = 'tax_' + suffix, file = 'file_' + suffix
    for (const [field, source] of Object.entries({property_assessed_value_amount: 'total_assmt',
      yearly_tax_amount: 'total_taxes', property_exemption_amount: 'total_exempt',
      property_land_amount: 'land_value', property_building_amount: 'bldg_value'}))
      if (taxes[name][field] != null) map(name, [0, source], {entity: tax, field})
    await writeJson(request, requests[name])
    await link('source_http_request_has_source_document', request, input.capture_documents[name])
    await writeJson(tax, taxes[name])
    await link('tax_has_source_http_request', tax, request)
    await link('property_has_tax', 'property', tax)
    await writeJson(file, {name: 'City of Providence ' + name + ' Property Tax Roll ' + b.tax_map + '.json',
      original_url: original(requests[name])})
    await link('file_has_source_http_request', file, request)
    await link('property_has_file', 'property', file)
  }
  await link('property_has_source_http_request', 'property', 'source_http_request_2026')
  await link('location_has_source_http_request', 'location', 'source_http_request_2026')
  await link('normalized_address_has_source_http_request', 'normalized_address', 'source_http_request_2024')
  map('fy2026', [0, 'tax_map'], {entity: 'parcel', field: 'parcel_identifier'})
  await writeJson('parcel', {parcel_identifier: b.tax_map})
  await link('property_has_parcel', 'property', 'parcel')
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request_2026')
}
