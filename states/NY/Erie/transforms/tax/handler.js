// NYS ORPTS Erie assessment rolls
const url = 'https://data.ny.gov/resource/7vem-aaz7.json'
const fields =
  'county_name,municipality_code,swis_code,print_key_code,municipality_name,parcel_address_number,parcel_address_street,parcel_address_suff,property_class,roll_year,assessment_land,assessment_total,full_market_value,county_taxable_value,town_taxable_value,school_taxable'
const valid = (id) =>
  typeof id === 'string' && /^14\d{4}\d{1,3}(?:\.\d*)?-\d+(?:\.\d+)?-\d+(?:\.\d+)?$/.test(id)

function query(id) {
  return {
    $select: [fields],
    county_name: ['Erie'],
    swis_code: [id.slice(0, 6)],
    print_key_code: [id.slice(6)],
    $order: ['roll_year DESC'],
    $limit: ['101'],
  }
}
function exact(data, id) {
  const rows = data
  return (
    valid(id) &&
    Array.isArray(rows) &&
    rows.length < 101 &&
    rows.every(
      (a) =>
        a &&
        Object.keys(a).every((k) => fields.split(',').includes(k)) &&
        a.swis_code === id.slice(0, 6) &&
        a.print_key_code === id.slice(6) &&
        a.county_name === 'Erie',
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
  const id = (q?.swis_code?.[0] ?? '') + (q?.print_key_code?.[0] ?? '')
  if (
    !valid(id) ||
    (archive.request_identifier != null && archive.request_identifier !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id) ||
    !matches(c.request, query(id), archive.sourceUrl) ||
    !exact(data, id)
  )
    return reject('EVIDENCE_CONFLICT')
  if (!data.length) return skip('NO_SOURCE_RECORD')
  const result = verify(data, id)
  if (!result) return reject('INVALID_RECORD')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, obj, trace = {}, name = type, index = 0) {
    for (const [field, attr] of Object.entries(trace))
      if (obj[field] != null) map('record', [index, attr], { entity: name, field })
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
    name: 'NYS ORPTS Erie assessment rolls ' + id,
    original_url: archive.sourceUrl,
  })
  await emit('normalized_address', result.site, {
    street_number: 'parcel_address_number',
    street_name: 'parcel_address_street',
    street_suffix_type: data[0].parcel_address_suff
      ? 'parcel_address_suff'
      : 'parcel_address_street',
    municipality_name: 'municipality_name',
  })
  map('record', [0, 'swis_code'], { entity: 'property', field: 'parcel_identifier' })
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
    parcel_identifier: 'print_key_code',
    property_usage_type: 'property_class',
  })
  await emit('location', loc, { block: 'print_key_code', lot: 'print_key_code' })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_file', 'property', 'file')
  await link('property_has_location', 'property', 'location')
}
// Retrieve every published year. One parcel has one linked situs. Reject
// inconsistent histories and the query limit rather than silently dropping rows.
const amount = (v) =>
  typeof v === 'string' && /^\d+$/.test(v) && Number.isSafeInteger(Number(v)) ? Number(v) : null
function verify(data, id) {
  if (data.length >= 101) return
  const first = data[0],
    loc = location(first.print_key_code)
  if (
    !loc ||
    typeof first.municipality_code !== 'string' ||
    !/^14\d{4}$/.test(first.municipality_code) ||
    first.municipality_code.slice(0, 4) !== id.slice(0, 4)
  )
    return
  let site
  const taxes = []
  for (const a of data) {
    if (
      a.municipality_code !== first.municipality_code ||
      !clean(a.municipality_name) ||
      !clean(a.parcel_address_street) ||
      (a.parcel_address_suff != null && typeof a.parcel_address_suff !== 'string')
    )
      return
    const current = address(
      a.parcel_address_number,
      [a.parcel_address_street, a.parcel_address_suff].filter(Boolean).join(' '),
      a.municipality_name,
    )
    if (!current || (site && JSON.stringify(site) !== JSON.stringify(current))) return
    site = current
    const year = amount(a.roll_year),
      land = amount(a.assessment_land),
      total = amount(a.assessment_total),
      market = amount(a.full_market_value)
    if (
      year < 1900 ||
      year > new Date().getUTCFullYear() + 1 ||
      (taxes.length && taxes.at(-1).tax_year <= year) ||
      land === null ||
      total <= 0 ||
      land > total ||
      market === null
    )
      return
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
    for (const [field, key] of [
      ['county_taxable_value_amount', 'county_taxable_value'],
      ['city_taxable_value_amount', 'town_taxable_value'],
      ['school_taxable_value_amount', 'school_taxable'],
    ]) {
      if (a[key] == null) continue
      const n = amount(a[key])
      if (n === null) return
      tax[field] = n
    }
    taxes.push(tax)
  }
  return { site, loc, prop: property(id, first.property_class), taxes, first }
}
async function publish(result, emit, link) {
  await base(result, emit, link)
  const { first, taxes } = result
  await emit(
    'tax_authority',
    {
      authority_name: first.municipality_name,
      authority_category: 'Municipal',
      authority_account_identifier: first.municipality_code,
    },
    { authority_name: 'municipality_name', authority_account_identifier: 'municipality_code' },
  )
  await link('property_has_tax_authority', 'property', 'tax_authority')
  for (const [index, tax] of taxes.entries()) {
    const name = 'tax_' + tax.tax_year
    await emit(
      'tax',
      tax,
      {
        tax_year: 'roll_year',
        property_land_amount: 'assessment_land',
        property_assessed_value_amount: 'assessment_total',
        property_market_value_amount: 'full_market_value',
        county_taxable_value_amount: 'county_taxable_value',
        city_taxable_value_amount: 'town_taxable_value',
        school_taxable_value_amount: 'school_taxable',
      },
      name,
      index,
    )
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file')
    // This edge is singular for the entire publication.
    if (index === 0) await link('tax_has_authority', name, 'tax_authority')
  }
}
