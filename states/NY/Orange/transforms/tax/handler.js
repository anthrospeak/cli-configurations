// Orange numeric SBLs with a whole section and no fourth (suffix) component.
// Each local print key must round-trip to the requested, unmodified SWIS/SBL.
function key(id) {
  const parts = typeof id === 'string' && /^(33\d{4})(\d{3})000(\d{4})(\d{3})(\d{3})0000$/.exec(id)
  if (!parts) return null
  const [, swis, section, block, lot, fraction] = parts
  const whole = (s) => s.replace(/^0+/, '')
  const sublot = fraction.replace(/0+$/, '')
  if (!whole(section) || !whole(block) || !whole(lot)) return null
  const printedLot = whole(lot) + (sublot ? '.' + sublot : '')
  return {
    swis,
    print: [whole(section), whole(block), printedLot].join('-'),
    block: whole(block),
    lot: printedLot,
  }
}

const url = 'https://data.ny.gov/resource/7vem-aaz7.json'
const fields = [
  'roll_year',
  'county_name',
  'swis_code',
  'print_key_code',
  'municipality_code',
  'municipality_name',
  'property_class',
  'parcel_address_number',
  'parcel_address_street',
  'parcel_address_suff',
  'assessment_land',
  'assessment_total',
  'full_market_value',
  'county_taxable_value',
  'school_taxable',
]
function query(id) {
  const { swis, print } = key(id)
  // No date filter. The 101st row is an overflow sentinel, never a truncated success.
  return {
    $select: [fields.join(',')],
    swis_code: [swis],
    print_key_code: [print],
    county_name: ['Orange'],
    $limit: ['101'],
    $order: ['roll_year DESC'],
  }
}
function matches(data, id) {
  const { swis, print } = key(id)
  return (
    Array.isArray(data) &&
    data.length > 0 &&
    data.length < 101 &&
    data.every(
      (a) =>
        a?.county_name === 'Orange' &&
        a.swis_code === swis &&
        a.print_key_code === print &&
        Object.keys(a).every((k) => fields.includes(k)),
    )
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
    county_name: 'Orange',
    state_code: 'NY',
    country_code: 'US',
  }
}
function property(id, code) {
  check(['210', '220', '230', '311'].includes(code))
  const result = {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type: { 210: 'SingleFamily', 220: '2Units', 230: '3Units', 311: 'VacantLand' }[code],
  }
  if (code !== '311') result.property_usage_type = 'Residential'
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
  retry,
}) {
  const archive = input?.captures
  if (!Array.isArray(archive?.captures)) return block('UNSUPPORTED_CAPTURE_FORMAT')
  const [cap] = archive.captures
  if (!cap) return reject('MISSING_CAPTURE')
  const req = cap.request,
    doc = input.capture_documents?.assessment
  if (!doc) return block('EMBED_CAPTURES_REQUIRED')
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
  if ([429, 500, 502, 503, 504].includes(data?.error?.code)) return retry('TEMPORARY_SERVICE_ERROR')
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
  // A local tax map section is not a PLSS section.
  await emit(
    'location',
    'location',
    {
      township: null,
      range: null,
      section: null,
      block: key(id).block,
      lot: key(id).lot,
      ...record.point,
    },
    'location',
  )
  await publish(record, emit, link)
}

function identifier(data) {
  const a = data?.[0]
  if (typeof a?.swis_code !== 'string' || typeof a.print_key_code !== 'string') return null
  const parts = /^([1-9]\d{0,2})-([1-9]\d{0,3})-([1-9]\d{0,2})(?:\.(\d{1,3}))?$/.exec(
    a.print_key_code,
  )
  if (!parts) return null
  const [, section, block, lot, fraction = ''] = parts
  return (
    a.swis_code +
    section.padStart(3, '0') +
    '000' +
    block.padStart(4, '0') +
    lot.padStart(3, '0') +
    fraction.padEnd(3, '0') +
    '0000'
  )
}
function integer(v) {
  check(typeof v === 'string' && /^\d+$/.test(v) && Number.isSafeInteger(Number(v)))
  return Number(v)
}
function read(data, id) {
  const latest = data[0]
  const street = (a) =>
    [a.parcel_address_street, a.parcel_address_suff].map(clean).filter(Boolean).join(' ')
  check(clean(latest.parcel_address_street))
  const site = address(latest.parcel_address_number, street(latest), latest.municipality_name)
  const code = latest.municipality_code
  check(typeof code === 'string' && /^33\d{4}$/.test(code) && code.slice(0, 4) === id.slice(0, 4))
  const prop = property(id, latest.property_class)
  // One current site per parcel. An older vacant roll may predate house numbering.
  const rows = data.map((a, i) => {
    check(typeof a.property_class === 'string' && /^\d{3}$/.test(a.property_class))
    check(
      a.municipality_code === code &&
        clean(a.municipality_name) === site.municipality_name &&
        street(a) === street(latest) &&
        (clean(a.parcel_address_number) === site.street_number ||
          (i > 0 && !clean(a.parcel_address_number) && /^3\d{2}$/.test(a.property_class))),
    )
    const year = integer(a.roll_year)
    check(!i || year < integer(data[i - 1].roll_year))
    const tax = assessment(
      year,
      integer(a.assessment_land),
      integer(a.assessment_total),
      a.full_market_value == null ? null : integer(a.full_market_value),
    )
    for (const [field, target] of [
      ['county_taxable_value', 'county_taxable_value_amount'],
      ['school_taxable', 'school_taxable_value_amount'],
    ]) {
      if (a[field] != null) tax[target] = integer(a[field])
    }
    return tax
  })
  return { site, prop, rows, code, title: 'NYS ORPTS final assessment rolls' }
}
async function publish({ site, rows, code }, emit, link) {
  await emit(
    'tax_authority',
    'tax_authority',
    {
      authority_name: site.municipality_name,
      authority_category: 'Municipal',
      authority_account_identifier: code,
    },
    'tax_authority',
  )
  for (const tax of rows) {
    const name = 'tax_' + tax.tax_year
    await emit('tax', name, tax, 'tax')
    await link('tax_has_file', name, 'file')
    // The group schema permits one authority relationship.
    if (tax === rows[0]) await link('tax_has_authority', name, 'tax_authority')
  }
}
