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
// ORPTS assessor manuals, RPTL §§ 425, 458-a and 467. The application digit
// selects jurisdictions. There is no STAR enum and no reliable dollar amount
// when a zero field coexists with a reduced taxable base.
function exemptions(raw, tax) {
  const result = []
  const scopes = {
    0: ['County', 'Municipal', 'School District'],
    1: ['County', 'Municipal'],
    2: ['County'],
    3: ['Municipal'],
    4: ['School District'],
    5: ['County', 'School District'],
    6: ['Municipal', 'School District'],
  }
  for (const key of Object.keys(raw)) {
    const index = /^exemption_code_([1-9]\d*)$/.exec(key)?.[1]
    if (!index) continue
    const code = raw[key]
    const suffix = index === '1' ? '' : '_' + (Number(index) - 1)
    const applies = raw['exemption_application_number' + suffix]
    const categories = scopes[applies]
    if (!Array.isArray(categories)) continue
    const entity = { tax_year: tax.tax_year, exemption_type: null }
    if (code === '4180') entity.exemption_type = 'Senior'
    else if (code === '4112' || code === '4113') entity.exemption_type = 'Wid/Vet/Dis'
    else if (!(['4183', '4185'].includes(code) && applies === '4')) continue
    const bases = categories.map(
      (k) =>
        ({
          County: tax.county_taxable_value_amount,
          Municipal: tax.city_taxable_value_amount,
          'School District': tax.school_taxable_value_amount,
        })[k],
    )
    if (new Set(bases).size === 1) entity.taxable_value_amount = bases[0]
    const values = categories.map(
      (k) =>
        raw[
          'exemption_amount_' +
            { County: 'county', Municipal: 'city', 'School District': 'school' }[k] +
            '_' +
            index
        ],
    )
    if (new Set(values).size === 1 && /^[1-9]\d*$/.test(values[0]))
      entity.exemption_value = integer(values[0])
    result.push({ entity, categories, name: 'tax_exemption_' + tax.tax_year + '_' + index })
  }
  return result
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
  const { site, rows, a, parts } = read(data, id)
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
    property_type: 'LandParcel',
  }
  // NYS ORPTS class families. The roll does not establish a particular structure form.
  const usage = {
    1: 'Agricultural',
    2: 'Residential',
    4: 'Commercial',
    5: 'Recreational',
    7: 'Industrial',
  }[a.property_class?.[0]]
  if (usage) property.property_usage_type = usage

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
  const location = { township: null, range: null, section: null, ...parts }

  await emit('location', 'location', location, 'location')
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'parcel')
  const length = a.depth ? integer(a.depth) || null : null,
    width = a.front ? integer(a.front) || null : null
  const acres = null
  const area = null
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

  // Keep deed references without creating a transfer from roll years.
  const deeds = new Set()
  for (const { book, page } of rows) {
    if (!book || !page || !/^(?!0+$)\d+$/.test(book) || !/^(?!0+$)\d+$/.test(page)) continue
    const key = book + '_' + page
    if (deeds.has(key)) continue
    deeds.add(key)
    const name = 'deed_' + deeds.size
    await emit('deed', name, { book: String(book), page: String(page) })
    await link('deed_has_file', name, 'file')
  }

  // Use only the latest roll. Avoid inventing a second surname from a joint entry.
  const owner = clean(a.primary_owner_first_name ? null : a.primary_owner_last_name)
  const person =
    /^([A-Z][A-Z'-]+), ([A-Z]+)(?: ([A-Z]))?(?: (JR|SR|II|III|IV))?(?: & [A-Z]+(?: [A-Z])?)?$/.exec(
      owner,
    )
  const company = /^[A-Z0-9 .'-]+ (?:LLC|INC|CORP|LTD)\.?$/.test(owner)
  if (person || company) {
    const title = (v) => v.toLowerCase().replace(/(^|['-])[a-z]/g, (s) => s.toUpperCase())
    const type = person ? 'person' : 'company'
    const record = person
      ? {
          first_name: title(person[2]),
          last_name: title(person[1]),
          middle_name: person[3] || null,
          suffix_name: { JR: 'Jr.', SR: 'Sr.' }[person[4]] || person[4] || null,
          prefix_name: null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        }
      : { name: owner, sunbiz_document_number: null }
    await emit(type, type, record)
    await link(type + '_has_property', type, 'property')
    // Owner mailing fields are never used for the property's address.
    const mail =
      a.mailing_address_prefix || a.mailing_address_country
        ? null
        : [
            null,
            a.mailing_address_number,
            [a.mailing_address_street, a.mailing_address_suff].map(clean).filter(Boolean).join(' '),
          ]
    const city = clean(a.mailing_address_city)
    const zip = clean(a.mailing_address_zip)
    if (
      mail &&
      clean(a.mailing_address_state) === 'NY' &&
      city &&
      /^11[789]\d{2}(-\d{4})?$/.test(zip) &&
      !a.mailing_address_po_box
    ) {
      let postal
      try {
        postal = address(mail[1], mail[2], city, null, zip)
      } catch {
        /* Non-street mail stays in the capture. */
      }
      if (postal) {
        delete postal.municipality_name
        delete postal.county_name
        postal.city_name = city
        await emit('normalized_address', 'normalized_address_mail', postal)
        await link(type + '_has_mailing_address', type, 'normalized_address_mail')
      }
    }
  }

  const authorities = new Map()
  for (const { tax, town, code, school, district, raw } of rows) {
    const name = 'tax_' + tax.tax_year
    await emit('tax', name, tax, 'tax')

    const benefits = exemptions(raw, tax)
    for (const benefit of benefits) await emit('tax_exemption', benefit.name, benefit.entity)
    for (const [category, label, account] of [
      ['County', 'Suffolk', null],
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
      for (const benefit of benefits) {
        if (benefit.categories.includes(category))
          await link('tax_jurisdiction_has_tax_exemption', authorities.get(unique), benefit.name)
      }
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
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
