import * as cheerio from 'cheerio'
const base = 'https://secured.rutherfordcountytn.gov/OFS/WP/'
const search = 'PropertySearch/QuickPropertySearchAsync'
const form = 'RealEstate=true&AlterCriteria=True&SelectedSearch=3&SingleSearchCriteria='
const parcel = /^\d{3}[A-Z]{0,2}(?:-[A-Z0-9]{1,3})?-\d{3}\.\d{2}-(?:[A-Z0-9]+-)?[A-Z0-9]+$/
function accountFor(body, id) {
  const entries = [
    ...body.matchAll(/OnSearchGridSelectAccount\((\d+),false\);return false;" href="">([^<]+)</g),
  ]
  if (entries.length !== 1 || entries[0][2].trim() !== id)
    throw invalidSourceRecord;
  return entries[0][1]
}
function verify(card, history, id, key) {
  const field = (name) => card.match(new RegExp('for="' + name + ':">[^<]*</label>\\s*([^<]*)'))?.[1].trim()
  if (
    field('Map___Parcel') !== id ||
    field('Account_Number') !== key ||
    !field('Location') ||
    !history.includes('PrintHistorical(' + key + ')') ||
    history.match(/Historical Details - Map &amp; Parcel No\. ([^<]+)/)?.[1].trim() !== id
  )
    throw invalidSourceRecord;
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const placeholder =
  /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNDEFINED|UNADDRESSED|VACANT|TBA|UNNAMED|NONE|NULL|TBD|NA|N\/A|NOT (?:AVAILABLE|ASSIGNED)|NO ADDRESS|TEST|INVALID|MULTIPLE|VARIOUS|REDACTED|WITHHELD|PENDING|NOT APPLICABLE|NO STREET|NO NAME|UNDEVELOPED|TO BE DETERMINED|UNK|UNLISTED|UNSPECIFIED|NOT PROVIDED|P\.?\s*O\.? BOX)\b/
function address(street, unit, city, zip, state = 'TN', county = 'Rutherford') {
  const suffixes = {
    DR: 'Dr',
    DRIVE: 'Dr',
    RD: 'Rd',
    ROAD: 'Rd',
    ST: 'St',
    STREET: 'St',
    LN: 'Ln',
    LANE: 'Ln',
    CT: 'Ct',
    COURT: 'Ct',
    AV: 'Ave',
    AVE: 'Ave',
    AVENUE: 'Ave',
    PL: 'Pl',
    PLACE: 'Pl',
    CV: 'Cv',
    COVE: 'Cv',
    PKWY: 'Pkwy',
    PARKWAY: 'Pkwy',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    WAY: 'Way',
    PIKE: 'Pike',
    TER: 'Ter',
    TERRACE: 'Ter',
    TRL: 'Trl',
    TRAIL: 'Trl',
    HWY: 'Hwy',
    HIGHWAY: 'Hwy',
    PT: 'Pt',
    POINT: 'Pt',
    SQ: 'Sq',
    SQUARE: 'Sq',
    XING: 'Xing',
    CROSSING: 'Xing',
    WALK: 'Walk',
    LOOP: 'Loop',
    RUN: 'Run',
    PLZ: 'Plz',
    PLAZA: 'Plz',
    PASS: 'Pass',
    PATH: 'Path',
    RDG: 'Rdg',
    RIDGE: 'Rdg',
    BND: 'Bnd',
    BEND: 'Bnd',
    TRCE: 'Trce',
    TRACE: 'Trce',
  }
  if ([street, city, unit].some((v) => placeholder.test(clean(v)))) throw invalidSourceRecord;
  const parts = clean(street).replace(/\./g, '').split(' ')
  const number = parts.shift(),
    direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const post = parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes[parts.pop()]
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(zip))
  if (
    !/^[0-9]+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    !suffix ||
    !/[A-Z0-9]/.test(parts.join('')) ||
    parts.some(
      (p) => direction.test(p) || !/^[-A-Z0-9']+$/.test(p) || /^(?:UNIT|SUITE|STE|APT|BLDG)$/.test(p),
    ) ||
    (unit && (!/^[A-Z0-9]+$/.test(unit) || /^0+$/.test(unit))) ||
    (city !== null && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip !== null && (!postal || /^(00000|99999)$/.test(postal[1]))) ||
    !/^[A-Z]{2}$/.test(state)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    ...(county ? { county_name: county } : {}),
    city_name: city,
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    route_number: null,
  }
}
function site(line, city, zip, unit = '') {
  const m = /^(.+?)(?:,?\s+(?:UNIT |STE |APT |SUITE |#\s*)([A-Z0-9]+))?$/.exec(line)
  if (!m || !city || !zip || (unit && m[2] !== unit)) throw invalidSourceRecord;
  return address(m[1], m[2], city, zip)
}
function dollars(value) {
  if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(value))
    throw Error('Missing or invalid dollar value')
  return Number(value.replace(/[$,]/g, ''))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = Object.fromEntries(captures.map((c) => [c.name, c.request]))
  const r = request.result
  const id = r?.body?.slice(form.length)
  if (
    captures.length !== 3 ||
    r?.url !== base + search ||
    r.method !== 'POST' ||
    r.body !== form + id ||
    !parcel.test(id) ||
    r.multiValueQueryString?.Length?.[0] !== '14'
  )
    throw invalidSourceRecord;
  const result = await readCapture('result'),
    history = await readCapture('history'),
    card = await readCapture('card')
  const key = accountFor(result, id)
  if (
    request.history?.url !== base + 'Historical/' + key ||
    request.history.method !== 'GET' ||
    request.history.multiValueQueryString?.['X-Requested-With']?.[0] !== 'XMLHttpRequest' ||
    request.card?.url !== base + 'Print/' + key ||
    request.card.method !== 'GET'
  )
    throw Error('Conflicting WebPro account')
  verify(card, history, id, key)
  const $ = cheerio.load(card),
    H = cheerio.load(history),
    R = cheerio.load(result)
  function field(name, optional = false) {
    const labels = $('li label').filter((_, el) => clean($(el).text()) === name.toUpperCase() + ':')
    if (!labels.length && optional) return ''
    if (labels.length !== 1) throw Error('Expected one ' + name + ' on property card')
    return clean(labels.parent().text())
      .slice(name.length + 1)
      .trim()
  }
  const lines = R('td.dxdvItem p.mb-0')
    .html()
    ?.split(/<br\s*\/?>/i)
    .map(clean)
  if (
    !lines ||
    lines.length !== 4 ||
    lines[3] ||
    field('Location') !== lines.slice(0, 3).join(' ') ||
    clean(H('label[for="Location_Address:"]').parent().text()) !==
      'LOCATION ADDRESS: ' + lines.slice(0, 2).join(' ')
  )
    throw invalidSourceRecord;
  const situs = site(...lines.slice(0, 3))
  const legal = clean(
    $('h4')
      .filter((_, el) => clean($(el).text()) === 'LEGAL DESCRIPTION')
      .next()
      .text(),
  )
  const plat = /^LOT ([A-Z0-9-]+) (?:BLK ([A-Z0-9-]+) )?(.+?)(?: SEC [A-Z0-9-]+)? (?:PB|DB) \S+ PG \S+/.exec(
    legal,
  )
  const kind = field('Building Type', true)
  const type = {
    'SINGLE FAMILY': 'SingleFamily',
    DUPLEX: 'Duplex',
    TRIPLEX: '3Units',
    QUADPLEX: '4Units',
    CONDOMINIUM: 'Condominium',
    TOWNHOUSE: 'Townhouse',
    'MOBILE HOME': 'MobileHome',
  }[kind]
  const property = {
    parcel_identifier: id,
    property_type: type ?? 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (plat && !/\b(?:PT|PART|LOTS|BLOCK|TRACT)\b/.test(plat[3])) property.subdivision = plat[3]
  const use = field('Property Use').split(' ')[0]
  if (['RESIDENTIAL', 'COMMERCIAL', 'INDUSTRIAL', 'AGRICULTURAL'].includes(use))
    property.property_usage_type = use[0] + use.slice(1).toLowerCase()
  const year = Number(field('Assessment Year'))
  if (!Number.isInteger(year) || year < 1900 || year > 2100) throw invalidSourceRecord;
  const built = Number(field('Year Built', true))
  if (built >= 1700 && built <= year) {
    property.property_structure_built_year = built
    if (kind) property.build_status = 'Improved'
  }
  const units = Number(field('Number of Living Units', true))
  if (Number.isSafeInteger(units) && units > 0) {
    property.number_of_units = units
    if (units <= 4) property.number_of_units_type = ['One', 'Two', 'Three', 'Four'][units - 1]
  }
  const sqft = field('Square Footage', true).replace(/,/g, '')
  if (type && use === 'RESIDENTIAL' && /^\d{2,}$/.test(sqft) && Number(sqft) > 0)
    property.livable_floor_area = sqft
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  for (const { name, request: req } of captures) {
    const src = 'source_http_request_' + name
    await writeJson(src, req)
    if (input.capture_documents?.[name])
      await link('source_http_request_has_source_document', src, input.capture_documents[name])
  }
  async function entity(type, name, value, ...sources) {
    await writeJson(name, value)
    for (const src of sources)
      await link(type + '_has_source_http_request', name, 'source_http_request_' + src)
  }
  await entity('property', 'property', property, 'card', 'result')
  await entity('normalized_address', 'normalized_address', situs, 'result', 'card', 'history')
  await link('property_has_address', 'property', 'normalized_address')
  await entity(
    'location',
    'location',
    { lot: plat?.[1] ?? null, block: plat?.[2] ?? null, section: null, township: null, range: null },
    'card',
  )
  await link('property_has_location', 'property', 'location')
  for (const src of ['card', 'history']) {
    const file = 'file_' + src
    await entity(
      'file',
      file,
      {
        name: 'Rutherford County ' + (src === 'card' ? 'property record card' : 'historical details'),
        original_url: request[src].url + (src === 'history' ? '?X-Requested-With=XMLHttpRequest' : ''),
      },
      src,
    )
    await link('property_has_file', 'property', file)
  }
  function rows(grid, headings) {
    const table = H('#' + grid)
    const header = table
      .find('thead th')
      .toArray()
      .map((c) => clean(H(c).text()))
    const body = table.find('tbody tr').toArray()
    if (table.length !== 1 || table.find('tfoot a').length || header.join('|') !== headings || !body.length)
      throw Error('Incomplete WebPro history')
    return body.map((row) => {
      const cells = H(row)
        .find('td')
        .toArray()
        .map((c) => clean(H(c).text()))
      if (cells.length !== header.length) throw Error('Malformed history row')
      return cells
    })
  }
  const years = new Set()
  for (const [raw, code, b, y, l, category, t] of rows(
    'grid',
    'YEAR|LAND USE CODE|BUILDING|YARD ITEMS|LAND VALUE|CATEGORY|TOTAL',
  )) {
    const tax_year = Number(raw)
    if (!/^\d{4}$/.test(raw) || tax_year > year || tax_year < 1900 || years.has(tax_year))
      throw invalidSourceRecord;
    years.add(tax_year)
    const [building, yard, land, total] = [b, y, l, t].map(dollars)
    if (building + yard + land !== total) throw Error('Conflicting appraisal components')
    const tax = {
      tax_year,
      property_building_amount: building,
      property_land_amount: land,
      property_market_value_amount: total,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    const sources = ['history']
    if (tax_year === year) {
      if (
        building !== dollars(field('Building Value')) ||
        yard !== dollars(field('Yard Item(s) Value')) ||
        land !== dollars(field('Land Market Value')) ||
        total !== dollars(field('Total Appraisal Market Value')) ||
        total !== dollars(result.match(/Total Appraised:\s*(\$[\d,.]+)/)?.[1])
      )
        throw Error('Current appraisal differs from history')
      const assessed = dollars(field('Total Assessed Value'))
      if (
        assessed !==
        dollars(field('Land Assessed Value')) +
          dollars(field('Building Assessed Value')) +
          dollars(field('Yard Item Assessed Value'))
      )
        throw Error('Conflicting assessed values')
      tax.property_assessed_value_amount = assessed
      sources.push('card', 'result')
    }
    const name = 'tax_' + raw
    await entity('tax', name, tax, ...sources)
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file_history')
    if (tax_year === year) await link('tax_has_file', name, 'file_card')
  }
  if (!years.has(year)) throw invalidSourceRecord;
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
