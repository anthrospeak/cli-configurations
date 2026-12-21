import { load } from 'cheerio'
const base = 'https://imslake.org/sd/lake/AssessorDB/'
const prefix = '#ctl00_contentPageContent_'
const valid = (id) =>
  typeof id === 'string' && /^(?:05|11|12|13|14|15)\d{8}$/.test(id)
function value($, key) {
  const field = $(prefix + key)
  if (field.length !== 1) throw Error('Missing or duplicate field ' + key)
  return field.text().trim().replace(/\s+/g, ' ')
}
function verify($, id) {
  if (
    !valid(id) ||
    value($, 'lblPropertyInformation') !== 'Location Information' ||
    value($, 'lblParcelNumberValue') !==
      id.replace(/(..)(..)(...)(...)/, '$1-$2-$3-$4') ||
    value($, 'lblAddress') !== 'Address:' ||
    value($, 'lblCity') !== 'City:' ||
    !$('title').text().includes('Lake County Township Assessors')
  )
    throw invalidSourceRecord;
  for (const key of [
    'lnkCountyTaxBill',
    'lnkCountyExemptions',
    'lnkCountyMap',
  ]) {
    const link = $(prefix + key)
    if (link.length !== 1 || !link.attr('href')?.endsWith('&pin=' + id))
      throw invalidSourceRecord;
  }
}
function number(text) {
  if (!/^(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)$/.test(text))
    throw Error('Invalid township number')
  const n = Number(text.replace(/,/g, ''))
  if (!Number.isSafeInteger(n)) throw Error('Invalid magnitude')
  return n
}
function grid($, key, header) {
  const table = $(prefix + key)
  if (table.length !== 1) throw Error('Missing or duplicate township grid')
  const rows = []
  table.find('tr').each((i, tr) => {
    const cells = []
    $(tr)
      .children('td, th')
      .each((_, cell) => {
        cells.push($(cell).text().trim().replace(/\s+/g, ' '))
      })
    if (i === 0) {
      if (cells.join('|').replace(/\s/g, '') !== header.replace(/\s/g, ''))
        throw Error('Unexpected township columns')
    } else {
      if (cells.length !== header.split('|').length)
        throw Error('Incomplete township row')
      rows.push(cells)
    }
  })
  if (!rows.length) throw invalidSourceRecord;
  return rows
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [c] = input.captures.captures,
    id = /^parcel-(\d{10})$/.exec(c?.name)?.[1]
  if (
    input.captures.captures.length !== 1 ||
    c?.request?.url !== base + 'PropertyDetail.aspx' ||
    c.request.method !== 'GET' ||
    c.request.multiValueQueryString ||
    c.request.body ||
    !input.capture_documents[c.name]
  )
    throw invalidSourceRecord;
  const $ = load(await readCapture(c.name))
  verify($, id)
  const field = (key) => value($, 'lbl' + key + 'Value')
  const site = field('Address').toUpperCase()
  const city = field('City').toUpperCase()
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|E|W|S|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|ST|DR|LN|CT|CIR|WAY|TRL|RD|PL|TER|BLVD|PKWY|RUN|SQ|PATH|GLN|PT|XING|CV|LOOP|HL|HWY)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      site,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    /\b(?:UNASSIGNED|NONE|NULL|VACANT|UNKNOWN|UNNAMED|NO ADDRESS|NO NAME|UNAVAILABLE|NOT AVAILABLE|UNK|N A|PENDING|TBD|TBA|NA|REDACTED|WITHHELD|UNDETERMINED|INVALID|MULTIPLE|TEST|X+|BOX|NOT ASSIGNED|UNADDRESSED|UNDEFINED|CONFIDENTIAL|MISSING|PLACEHOLDER)\b/.test(
      site + ' ' + city,
    ) ||
    /\b(?:APT|SUITE|STE|UNIT|LOT|BLDG|RD|DR|PL|AVE|LN|CT|BLVD|N|S|E|W)\b/.test(
      m[3],
    ) ||
    /^0+$/.test(m[6])
  )
    throw invalidSourceRecord;
  const address = {
    country_code: 'US',
    state_code: 'IL',
    county_name: 'Lake',
    city_name: city,
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const emit = async (type, fields, key = type) => {
    await writeJson(key, fields)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[c.name],
  )
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const years = /^(\d{4}) \/ (\d{4})$/.exec(field('YearBuilt'))
  if (
    !years ||
    years
      .slice(1)
      .some((y) => +y < 1700 || +y > new Date().getUTCFullYear() + 1)
  )
    throw invalidSourceRecord;
  property.property_structure_built_year = +years[1]
  property.property_effective_built_year = +years[2]
  const area = number(field('LATotal'))
  if (
    area < 10 ||
    area !==
      number(field('LAFirst')) +
        number(field('LASecond')) +
        number(field('LAOther'))
  )
    throw invalidSourceRecord;
  property.livable_floor_area = String(area)
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: null,
    section: null,
    range: null,
    block: null,
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Lake County Township Assessors property record ' + id,
    original_url: c.request.url,
  })
  await link('property_has_file', 'property', 'file')
  const assessments = grid(
    $,
    'GridView1',
    'Year|Level|Farm Land Assessed|Farm Building Assessed|Land Assessed|Building Assessed|Total Assessed|Land Market|Building Market|Total Market',
  )
  const seen = new Set()
  for (const [y, level, ...values] of assessments) {
    if (!/^(?:19|20)\d\d$/.test(y) || seen.has(y))
      throw Error('Missing or duplicate assessment year')
    seen.add(y)
    const [
      farmLand,
      farmBuilding,
      land,
      building,
      total,
      landMV,
      buildingMV,
      market,
    ] = values.map((v) => number(v.replace(/^\$/, '')))
    if (
      farmLand + farmBuilding + land + building !== total ||
      Math.abs(landMV + buildingMV - market) > 1
    )
      throw Error('Conflicting assessment components')
    const key = 'tax_' + y
    await emit(
      'tax',
      {
        tax_year: +y,
        property_land_amount: land + farmLand,
        property_building_amount: building + farmBuilding,
        agricultural_valuation_amount: farmLand + farmBuilding,
        property_assessed_value_amount: total,
        property_market_value_amount: market,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      key,
    )
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file')
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
