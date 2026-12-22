import * as cheerio from 'cheerio'
const base = 'https://revenue.stlouisco.com/RealEstate/'
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
function locator(id) {
  if (typeof id !== 'string' || !/^\d{2}[A-Z]\d{6}$/.test(id))
    throw invalidSourceRecord;
  return id
}
function address(line) {
  const match =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+?) (AVE|RD|DR|CT|BLVD|ST|PL|TER|LN|HWY|WAY|CIR|PKWY|TRL|RUN|PLZ|PARK|SQ|XING|PASS|PT|CV|WALK|LOOP|PATH|HL|GLN|GRV|EXPY|TRCE|MDWS|RDG|BND|HLS|CTR|GLNS|EST|ESTS|PIKE|RIDGE|COURT|DRIVE|STREET|ROAD|PLACE|AVENUE|LANE|CIRCLE)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?, ([A-Z .'-]+), ([A-Z]{2}) (\d{5})(?:-(\d{4}))?$/.exec(
      line,
    )
  if (!match) throw Error('Unresolved property address or unit')
  const [, number, pre, name, suffix, post, unit, city, state, zip, plus] = match
  if (
    /^9{5,}$/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/[A-Z]/.test(city) ||
    /\b(NE|NW|SE|SW|N|S|E|W|APT|UNIT|STE|SUITE)\b/.test(name) ||
    /\b(UNKNOWN|UNK|UNNAMED|N A|NA|TBD|NONE|NULL|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO STREET|NO NAME|REDACTED|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|UNINCORPORATED|PO BOX|BOX|XXX+)\b/.test(
      [name, unit, city].join(' '),
    ) ||
    (unit && /^[0-]+$/.test(unit)) ||
    zip === '00000'
  )
    throw invalidSourceRecord;
  const long = {
    RIDGE: 'Rdg',
    COURT: 'Ct',
    DRIVE: 'Dr',
    STREET: 'St',
    ROAD: 'Rd',
    PLACE: 'Pl',
    AVENUE: 'Ave',
    LANE: 'Ln',
    CIRCLE: 'Cir',
  }
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: long[suffix] || suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit || null,
    city_name: city.replace(/\./g, ''),
    state_code: state,
    postal_code: zip,
    plus_four_postal_code: plus || null,
    country_code: 'US',
    route_number: null,
  }
}
function report($, id, year) {
  const one = (selector) => {
    const elements = $(selector)
    if (elements.length !== 1) throw Error('Missing or duplicate ' + selector)
    return clean(elements.text())
  }
  const own = (key) => one('[id$="OwnLeg_lab' + key + '"]')
  if (
    one('[id$="contentHeaderCenter"]') !== 'ST. LOUIS COUNTY, MISSOURI' ||
    one('title') !== 'PRINT ALL: ' + id + ' - ' + year ||
    own('LocatorNum') !== id ||
    own('TaxYear') !== year ||
    !/^20\d{2}$/.test(year) ||
    $('form').attr('action') !== 'PrintAll.aspx?LocatorNum=' + id ||
    $('.CatDataSubTitle').length < 3
  )
    throw invalidSourceRecord;
  $('.CatDataSubTitle').each((_, el) => {
    const title = clean($(el).text())
    if (
      ![id, id + ' - ' + year, id + ' - ALL AVAILABLE YEARS', id + ' - ' + year + ' - CARD 1'].includes(
        title,
      )
    )
      throw invalidSourceRecord;
  })
  const line = one('h4.text-center')
  $('br').replaceWith(', ')
  if (own('TaxAddr') !== line) throw Error('Conflicting situs in report')
  const site = address(line)
  const municipality = own('CityName')
  if (
    site.state_code !== 'MO' ||
    !/^63[01]\d{2}$/.test(site.postal_code) ||
    /^(?:CITY OF )?(ST\.?|SAINT) LOUIS(?: CITY)?$/.test(municipality)
  )
    throw invalidSourceRecord;
  site.county_name = 'St. Louis'
  if (municipality && municipality !== 'UNINCORPORATED' && !/UNKNOWN|NONE|N\/A/.test(municipality))
    site.municipality_name = municipality
  return { site, own, line }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const q = req?.multiValueQueryString
  const id = locator(q?.LocatorNum?.[0])
  if (
    captures.length !== 1 ||
    captures[0].name !== 'report' ||
    req.method !== 'POST' ||
    req.url !== base + 'PrintAll.aspx' ||
    q.LocatorNum.length !== 1 ||
    Object.keys(q).length !== 1 ||
    req.headers?.['content-type'] !== 'application/x-www-form-urlencoded'
  )
    throw invalidSourceRecord;
  const body =
    /^hidLocatorNum=([A-Z0-9]+)&hidELN=[^&]+&hidTaxYear=(\d{4})&hidCardNum=1&hidINL=(?:True|False)&hidISL=(?:True|False)&hidICL=(?:True|False)&hidINC=(?:True|False)&hidINY=(?:True|False)$/.exec(
      req.body,
    )
  if (!body || body[1] !== id) throw invalidSourceRecord;
  const year = body[2]
  const $ = cheerio.load(await readCapture('report'))
  const { site, own } = report($, id, year)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.report,
  )
  async function emit(type, values, name = type) {
    await writeJson(name, values)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  async function attach(type, value, key = type) {
    await emit(type, value, key)
    await link('property_has_' + type, 'property', key)
  }
  const dwelling = (key) => clean($('[id$="DwellingDataRes_lab' + key + '"]').text())
  const built = Number(dwelling('YearBuilt'))
  const units = Number(dwelling('LivingUnits'))
  if (
    (built && (!Number.isInteger(built) || built < 1700 || built > Number(year) + 1)) ||
    (units && (!Number.isInteger(units) || units < 0))
  )
    throw invalidSourceRecord;
  const usage = clean($('#asmt-year-' + year + ' td[data-title="Property Class"]').text())
  await emit('property', {
    property_type: 'LandParcel',
    parcel_identifier: id,
    property_legal_description_text: own('LegalDesc') || null,
    subdivision: own('SubdivisionName') || undefined,
    property_usage_type: {
      RESIDENTIAL: 'Residential',
      COMMERCIAL: 'Commercial',
      AGRICULTURAL: 'Agricultural',
    }[usage],
    number_of_units: units || undefined,
    property_structure_built_year: built || undefined,
    build_status: built ? 'Improved' : undefined,
  })
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  if (own('LotNum') || own('BlockNum'))
    await attach('location', {
      township: null,
      section: null,
      range: null,
      block: own('BlockNum') || null,
      lot: own('LotNum') || null,
    })
  const file = {
    name: 'St. Louis County real estate report ' + id + ' (' + year + ')',
    original_url: input.captures.sourceUrl,
  }
  await attach('file', file)
  function amount(text) {
    if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d\d)?$/.test(text)) throw Error('Invalid monetary amount')
    const n = Number(text.replace(/,/g, ''))
    if (!Number.isSafeInteger(Math.round(100 * n))) throw Error('Unsupported amount')
    return n
  }
  const cells = (el, selector) =>
    $(el)
      .find(selector)
      .toArray()
      .map((c) => clean($(c).text()))

  const years = new Set()
  const tables = $('#AssessmentValues table[id^="asmt-year-"]').toArray()
  const labels = cells('#AssessmentValues', '.year-title')
  if (!tables.length || tables.length !== labels.length) throw Error('Incomplete assessment history')
  for (const [i, table] of tables.entries()) {
    const y = labels[i]
    if (
      !/^\d{4}$/.test(y) ||
      Number(y) < 1900 ||
      Number(y) > Number(year) ||
      years.has(y) ||
      $(table).attr('id') !== 'asmt-year-' + y
    )
      throw invalidSourceRecord;
    years.add(y)
    const rows = $(table).find('tbody tr')
    if (
      rows.length !== 1 ||
      cells(table, 'thead th').join('|') !==
        'PROPERTY CLASS|APPRAISED LAND|APPRAISED IMPROVEMENTS|APPRAISED TOTAL|ASSESSED LAND|ASSESSED IMPROVEMENTS|ASSESSED TOTAL'
    )
      throw invalidSourceRecord;
    const row = cells(table, 'tbody td')
    if (row.length !== 7 || !row[0]) throw invalidSourceRecord;
    const [land, improvements, market, assessedLand, assessedImprovements, assessed] = row
      .slice(1)
      .map(amount)
    if (land + improvements !== market || assessedLand + assessedImprovements !== assessed)
      throw Error('Assessment components conflict with total')
    const name = 'tax_' + y
    await attach(
      'tax',
      {
        tax_year: Number(y),
        property_land_amount: land,
        property_building_amount: improvements,
        property_market_value_amount: market,
        property_assessed_value_amount: assessed,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      name,
    )
  }
  if (!years.has(year)) throw invalidSourceRecord;

  for (const y of years) await link('tax_has_file', 'tax_' + y, 'file')
  await attach('tax_authority', {
    authority_name: 'St. Louis County',
    authority_category: 'County',
    authority_account_identifier: null,
  })
  await link('tax_has_authority', 'tax_' + year, 'tax_authority')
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
