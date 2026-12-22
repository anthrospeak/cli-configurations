// NYS ORPTS uses SWIS followed by the print key as the parcel identifier.
const invalid = Symbol('invalid')
function check(ok) {
  if (!ok) throw invalid
}
function key(id) {
  check(
    typeof id === 'string' &&
      /^28\d{4}\d{1,2}(?:\.\d*)?-[A-Z0-9]+(?:\.\d*)?-[A-Z0-9]+(?:\.\d+)?$/.test(id),
    'Expected a Nassau SWIS and print key',
  )
  return { swis: id.slice(0, 6), print: id.slice(6) }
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
  check(!postal || /^11\d{3}(-\d{4})?$/.test(postal), 'Invalid property ZIP')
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
    county_name: 'Nassau',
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
// NY Department of Taxation and Finance, Property Assessment Data from Local Assessment Rolls.
const url = 'https://data.ny.gov/resource/7vem-aaz7.json'
// Ask the publisher for only the fields used as evidence. Do not capture owner
// identities, mail addresses, exemption applications or unrelated columns.
const fields = [
  'assessment_land',
  'assessment_total',
  'county_name',
  'county_taxable_value',
  'depth',
  'front',
  'full_market_value',
  'municipality_code',
  'municipality_name',
  'parcel_address_number',
  'parcel_address_street',
  'parcel_address_suff',
  'print_key_code',
  'property_class',
  'property_class_description',
  'roll_year',
  'school_district_code',
  'school_district_name',
  'school_taxable',
  'swis_code',
  'town_taxable_value',
]
function query(id) {
  const { swis, print } = key(id)
  return { $select: [fields.join(',')], swis_code: [swis], print_key_code: [print], county_name: ['Nassau'], $limit: ['101'] }
}
function integer(value) {
  check(
    typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)),
    'Invalid roll amount or year',
  )
  return Number(value)
}
function read(data, id) {
  const { swis, print } = key(id)
  check(
    Array.isArray(data) && data.length && data.length < 101,
    'Missing or incomplete assessment roll',
  )
  const years = new Set()
  let site
  const rows = data
    .map((a) => {
      check(a && Object.keys(a).every(k => fields.includes(k)), 'Unexpected assessment column')
      check(
        a.county_name === 'Nassau' &&
          a.swis_code === swis &&
          a.print_key_code === print &&
          a.municipality_code?.slice(0, 4) === swis.slice(0, 4),
        'Conflicting assessment identifier',
      )
      check(
        a.property_class === '210' &&
          a.property_class_description === 'One Family Year-Round Residence',
        'Expected one-family assessment',
      )
      const current = address(
        a.parcel_address_number,
        [a.parcel_address_street, a.parcel_address_suff].map(clean).filter(Boolean).join(' '),
        a.municipality_name,
      )
      check(!site || JSON.stringify(current) === JSON.stringify(site), 'Conflicting roll addresses')
      site = current
      const tax = assessment(
        integer(a.roll_year),
        integer(a.assessment_land),
        integer(a.assessment_total),
        integer(a.full_market_value),
      )
      check(!years.has(tax.tax_year), 'Duplicate roll year')
      years.add(tax.tax_year)
      tax.county_taxable_value_amount = integer(a.county_taxable_value)
      tax.school_taxable_value_amount = integer(a.school_taxable)
      tax.city_taxable_value_amount = integer(a.town_taxable_value)
      return {
        tax,
        town: a.municipality_name,
        code: a.municipality_code,
        school: a.school_district_name,
        district: a.school_district_code,
        raw: a,
      }
    })
    .sort((a, b) => b.tax.tax_year - a.tax.tax_year)
  return { site, rows, a: rows[0].raw }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  check(
    captures.length === 1 && captures[0].name === 'assessment',
    'Expected one assessment response',
  )
  const req = captures[0].request,
    q = req.multiValueQueryString
  const data = JSON.parse(readCaptureBytes('assessment').toString())
  const id = data[0]?.swis_code + data[0]?.print_key_code
  const selector = input.captures.request_identifier
  check(selector == null || selector === id, 'Conflicting requested parcel')
  const expected = query(id)
  check(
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
  const { site, rows, a } = read(data, id)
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
    property_type: 'SingleFamily',
    property_usage_type: 'Residential',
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
  await emit('file', 'file', { name: 'NYS ORPTS assessment rolls ' + id, original_url }, 'file')
  const [, block, lot] = key(id).print.split('-')
  const location = {
    township: null,
    range: null,
    section: null,
    block: block.replace(/\.$/, ''),
    lot,
  }

  await emit('location', 'location', location, 'location')
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'parcel')
  const length = a.front ? integer(a.front) || null : null,
    width = a.depth ? integer(a.depth) || null : null
  // Frontage and depth do not establish polygon area.
  if (length || width)
    await emit(
      'lot',
      'lot',
      {
        lot_length_feet: length,
        lot_width_feet: width,
        lot_area_sqft: null,
        lot_type: null,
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
      ['County', 'Nassau', null],
      ['Municipal', town, code],
      ['School District', school, district],
    ]) {
      if (!clean(label)) continue
      check(!account || /^\d{6}$/.test(account), 'Invalid tax district')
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
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const pending = []
  try {
    await mapPreparedRecord({
      ...context,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalid) return context.reject('INVALID_ASSESSMENT_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
