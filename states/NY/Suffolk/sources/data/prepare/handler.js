// Suffolk County (NY) assessment identifiers and property location fields.
function check(ok, message) {
  if (!ok) throw Error(message)
}
function printParts(value) {
  check(
    typeof value === 'string' && /^\d+(?:\.\d*)?-\d+(?:\.\d*)?-\d+(?:\.\d+)?$/.test(value),
    'Expected section-block-lot print key',
  )
  const [, block, lot] = value.split('-')
  return { block: block.replace(/\.$/, ''), lot }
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
    /\b(?:UNKNOWN|UNK|UNAVAILABLE|TBD|UNDETERMINED|UNASSIGNED|NOT PROVIDED|NO SITUS|UNNAMED|VACANT|NONE|NULL|TBA|NA|NO (?:ADDRESS|STREET|NAME)|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE)|PO BOX)\b/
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
  check(!postal || /^11[789]\d{2}(-\d{4})?$/.test(postal), 'Invalid property ZIP')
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
    county_name: 'Suffolk',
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
      total > 0,
    'Invalid assessment',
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
  // A zero market field on a positive roll does not establish a market estimate.
  if (market > 0) tax.property_market_value_amount = market
  return tax
}
// New York Department of Taxation and Finance recommends SWIS concatenated with print key.
const url = 'https://data.ny.gov/resource/7vem-aaz7.json'
function query(id) {
  check(typeof id === 'string' && /^47\d{4}/.test(id), 'Expected Suffolk SWIS plus print key')
  printParts(id.slice(6))
  return {
    swis_code: [id.slice(0, 6)],
    print_key_code: [id.slice(6)],
    county_name: ['Suffolk'],
    $limit: ['101'],
  }
}
function integer(value) {
  check(
    typeof value === 'string' && /^\d+$/.test(value) && Number.isSafeInteger(+value),
    'Invalid roll amount or year',
  )
  return +value
}
function read(data, id) {
  check(
    Array.isArray(data) && data.length && data.length < 101,
    'Missing or incomplete roll history',
  )
  const years = new Set()
  let site
  const rows = data
    .map((a) => {
      check(
        a.county_name === 'Suffolk' &&
          a.swis_code === id.slice(0, 6) &&
          a.print_key_code === id.slice(6) &&
          /^47\d{4}$/.test(a.municipality_code) &&
          a.municipality_code.slice(0, 4) === id.slice(0, 4),
        'Conflicting assessment identifier',
      )
      const current = address(
        a.parcel_address_number,
        [a.parcel_address_street, a.parcel_address_suff].map(clean).filter(Boolean).join(' '),
        a.municipality_name,
      )
      check(
        !site || JSON.stringify(site) === JSON.stringify(current),
        'Conflicting property locations across rolls',
      )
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
        book: a.deed_book,
        page: a.page,
        raw: a,
      }
    })
    .sort((a, b) => b.tax.tax_year - a.tax.tax_year)
  return { site, parts: printParts(id.slice(6)), rows, a: rows[0].raw }
}
async function acquireParcel({ input, params, tools }) {
  check(
    input &&
      Object.keys(input).length === 1 &&
      Object.hasOwn(input, 'parcel_id') &&
      !Object.keys(params || {}).length,
    'Only parcel_id is supported',
  )
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(input.parcel_id),
  })
  check(response.status === 200, 'Assessment HTTP ' + response.status)
  read(response.json(), input.parcel_id)
  await tools.capture.save('assessment', response)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
