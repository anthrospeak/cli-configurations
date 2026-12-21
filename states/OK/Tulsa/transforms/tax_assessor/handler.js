import { load } from 'cheerio'
const url = 'https://assessor.tulsacounty.org/Property/Info'
const tidy = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const cells = ($, tr) =>
  $(tr)
    .children('th,td')
    .toArray()
    .map((el) => tidy($(el).text()))
function field($, label) {
  const row = $('#modernPropertyInfo th')
    .filter((_, el) => tidy($(el).text()) === label)
    .parent()
  if (row.length !== 1 || row.children('td').length !== 1) throw invalidSourceRecord;
  return row.children('td')
}
const bad =
  /\b(?:UNKNOWN|UNK|NA|N A|N\/A|NO ADDRESS|NO SITUS|UNASSIGNED|UNAVAILABLE|UNNAMED|UNADDRESSED|VACANT|NONE|NULL|TBD|PENDING|INVALID|TEST|TBA|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|NOT APPLICABLE|UNDETERMINED|UNDEFINED|NO STREET|PO BOX|P O BOX)\b/
function situs(line) {
  if (!line || bad.test(line)) throw Error('Missing situs')
  const zip = / (74\d{3})(?:-?(\d{4}))?$/.exec(line)
  if (!zip) throw Error('Missing situs ZIP')
  const text = line.slice(0, zip.index)
  // The assessor prints a single line. Only split an explicit locality, without
  // guessing the city from the county name, owner mailing address or ZIP.
  const city =
    / (TULSA|BROKEN ARROW|SAND SPRINGS|BIXBY|JENKS|GLENPOOL|OWASSO|SPERRY|SKIATOOK|SAPULPA|CATOOSA|COWETA|COLLINSVILLE|LEONARD|MOUNDS|KIEFER|LOTSEE|LIBERTY)$/.exec(
      text,
    )
  if (!city) throw Error('Missing or ambiguous situs city')
  return {
    ...street(text.slice(0, city.index)),
    city_name: city[1],
    county_name: 'Tulsa',
    state_code: 'OK',
    country_code: 'US',
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
  }
}
function street(line) {
  const unit = / (?:# *|(?:UNIT|STE|APT|SUITE) )([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift(),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const suffix = {
    AV: 'Ave',
    AVE: 'Ave',
    ST: 'St',
    RD: 'Rd',
    DR: 'Dr',
    PL: 'Pl',
    PKWY: 'Pkwy',
    CT: 'Ct',
    CIR: 'Cir',
    BLVD: 'Blvd',
    HWY: 'Hwy',
    EXPY: 'Expy',
    LN: 'Ln',
    TER: 'Ter',
    TR: 'Trl',
    TRL: 'Trl',
    WAY: 'Way',
    SQ: 'Sq',
    PLZ: 'Plz',
  }[parts.pop()]
  const name = parts.join(' ')
  if (
    bad.test(line) ||
    !suffix ||
    !/^[1-9]\d*[A-Z]?$/.test(street_number) ||
    !(/^[1-9]\d*(?:ST|ND|RD|TH)?$/.test(name) || /^[A-Z][A-Z '-]*$/.test(name)) ||
    parts.some((x) => dir.test(x)) ||
    /\b(?:APT|STE|UNIT|SUITE|BLDG|LOT|BOX|AND|OR)\b/.test(name) ||
    /^0+$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    street_number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
function verify($, account) {
  const header = $('#modernPropertyInfo h5').filter((_, el) => /^R\d/.test(tidy($(el).text())))
  const cell = field($, 'Situs Address'),
    line = tidy(cell.text())
  const id = tidy(field($, 'Parcel ID').text())
  if (
    header.length !== 1 ||
    tidy(header.text()) !== account ||
    !/^\d{5}-\d{2}-\d{2}-\d{5}$/.test(id) ||
    'R' + id.replace(/-/g, '') !== account ||
    cell.find('br').length ||
    tidy(header.next('h6').text()) !== line ||
    tidy($('title').text()) !== 'Tulsa County Assessor - ' + line
  )
    throw invalidSourceRecord;
  return { pin: id.replace(/-/g, ''), address: situs(line.toUpperCase()) }
}
function amount(v) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v)) throw Error('Invalid amount ' + v)
  return Number(v.replace(/[$,]/g, ''))
}
function buildings($) {
  const tables = $('table').filter((_, t) => tidy($(t).find('th').first().text()) === 'Tax Year')
  const years = new Map()
  for (const el of tables.toArray()) {
    const [upper, lower, ...rows] = $(el)
      .find('tr')
      .toArray()
      .map((tr) => cells($, tr))
    if (
      upper.join('|') !== 'Tax Year|Yr Blt|Property Type|Livable|Stories|Story Height|Baths|Roof' ||
      lower.join('|') !== 'Imp #|Use|Foundation|Exterior|HVAC Type' ||
      rows.length % 2
    )
      throw invalidSourceRecord;
    for (let i = 0; i < rows.length; i += 2) {
      const [yr, built, type, area, stories, height, baths, roof] = rows[i]
      const [n, use, foundation, exterior, hvac] = rows[i + 1]
      if (
        rows[i].length !== 8 ||
        rows[i + 1].length !== 5 ||
        !/^20\d\d$/.test(yr) ||
        !/^[1-9]\d*(?:\.0+)?$/.test(n)
      )
        throw invalidSourceRecord;
      if (!years.has(+yr)) years.set(+yr, [])
      const list = years.get(+yr)
      if (list.some((b) => b.number === +n)) throw Error('Duplicate improvement')
      const size = /^([\d,]+) sqft$/.exec(area)
      list.push({
        number: +n,
        built: /^\d{4}$/.test(built) && +built > 1600 && +built <= +yr + 1 ? +built : null,
        type,
        area: size ? amount(size[1]) : null,
        stories: stories ? amount(stories) : null,
        height,
        baths,
        roof,
        use,
        foundation,
        exterior,
        hvac,
      })
    }
  }
  const current = Math.max(
    ...$('#tax-table thead th')
      .toArray()
      .map((x) => +tidy($(x).text())),
  )
  if (!Number.isInteger(current) || current < 1900 || Math.max(...years.keys()) > current)
    throw invalidSourceRecord;
  if ($('#AccountBadge_Vacant').length && years.has(current)) throw invalidSourceRecord;
  return years.get(current) || []
}
function valuations($) {
  const table = $('#tax-table'),
    ex = $('table.table-exemption')
  const header = (t) =>
    t
      .find('thead th')
      .toArray()
      .slice(1)
      .map((x) => tidy($(x).text()))
  const years = header(table)
  if (
    table.length !== 1 ||
    !years.length ||
    new Set(years).size !== years.length ||
    years.some((y) => !/^20\d\d$/.test(y)) ||
    ex.length > 1 ||
    (ex.length && header(ex).join() !== years.join())
  )
    throw invalidSourceRecord;
  const rows = new Map()
  for (const el of table.find('tbody tr').toArray()) {
    const [label, ...values] = cells($, el)
    if (rows.has(label)) throw invalidSourceRecord;
    rows.set(label, values)
  }
  return years.map((year, i) => {
    function value(name) {
      const row = rows.get(name)
      if (row?.length !== years.length) throw invalidSourceRecord;
      return amount(name === 'Exemptions' ? row[i].replace(/^-/, '') : row[i])
    }
    const market = value('Fair Cash(Market) Value'),
      land = value('Land Value'),
      building = value('Improvement Value')
    const gross = value('Gross Assessed Value'),
      exemption = value('Exemptions'),
      net = value('Net Assessed Value')
    if (gross - exemption !== net || Math.abs(land + building - market) > 1)
      throw Error('Conflicting tax components')
    if (
      +year === Math.max(...years.map(Number)) &&
      (amount(tidy($('#MarketValueHeader').parent().text())) !== market ||
        amount(tidy($('#NetAssessedValHeader').parent().text())) !== net)
    )
      throw invalidSourceRecord;
    const tax = {
      tax_year: +year,
      property_land_amount: land,
      property_building_amount: building,
      property_market_value_amount: market,
      property_assessed_value_amount: gross,
      property_exemption_amount: exemption,
      property_taxable_value_amount: net,
      millage_rate: value('Tax Rate'),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    // The displayed bill is only an estimate. The capped amount precedes the assessment ratio.
    const claims = []
    for (const tr of ex.find('tbody tr').toArray()) {
      const cols = $(tr).children('td')
      if (cols.length !== years.length) throw invalidSourceRecord;
      if (cols.eq(i).find('.fa-check').length) claims.push(tidy($(tr).children('th').text()))
    }
    return { tax, claims }
  })
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  const account = q?.accountNo?.[0]
  if (
    captures.length !== 1 ||
    captures[0].name !== 'property' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    !/^R\d{14}$/.test(account) ||
    !Array.isArray(q.accountNo) ||
    q.accountNo.length !== 1 ||
    Object.keys(q).length !== 1 ||
    !input.capture_documents.property
  )
    throw invalidSourceRecord;
  const $ = load(await readCapture('property'))
  const { pin, address } = verify($, account)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, key, obj) {
    await writeJson(key, obj)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.property,
  )
  const raw = tidy(field($, 'Legal Description').text())
  const m =
    /^Subdivision: (.+?) \((\d{5})\)\s*Legal: (.*?)\s*Section: (\d+) Township: (\d+) Range: (\d+)$/.exec(
      raw,
    )
  if (!m || !pin.startsWith(m[2]) || pin.slice(7, 9) !== m[4])
    throw invalidSourceRecord;
  const lotBlock = /^(?:LT|LOT) (\d+[A-Z]?)(?: (?:BLK|BLOCK) (\d+[A-Z]?))?$/.exec(m[3])
  const location = {
    section: m[4],
    township: m[5],
    range: m[6],
    lot: lotBlock?.[1] || null,
    block: lotBlock?.[2] || null,
  }
  const property = {
    parcel_identifier: pin,
    property_type: 'LandParcel',
    property_legal_description_text: m[3] || null,
  }
  if (m[1] !== 'UNPLATTED') property.subdivision = m[1]
  const b = buildings($)
  const usage = tidy(field($, 'Account Type').text())
  if (['Residential', 'Commercial', 'Industrial', 'Agricultural'].includes(usage))
    property.property_usage_type = usage
  if (b.length) property.build_status = 'Improved'
  else if ($('#AccountBadge_Vacant').length) property.build_status = 'VacantLand'
  if (b.length === 1 && b[0].built) property.property_structure_built_year = b[0].built
  await emit('property', 'property', property)
  for (const [key, obj] of [
    ['location', location],
    ['normalized_address', address],
    ['file', { name: 'Tulsa County Assessor ' + account, original_url: url + '?accountNo=' + account }],
  ]) {
    await emit(key, key, obj)
    await link('property_has_' + (key === 'normalized_address' ? 'address' : key), 'property', key)
  }
  const assessments = valuations($)
  let linked = false
  for (const { tax, claims } of assessments.sort((a, b) => b.tax.tax_year - a.tax.tax_year)) {
    const key = await emit('tax', 'tax_' + tax.tax_year, tax)
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file')
    // The Tax schema has one direct exemption relationship. Keep all reported annual totals.
    const type = {
      Homestead: 'Homestead',
      'Additional Homestead': 'Add. Homestead',
      'Senior Valuation Limitation': 'Senior',
      '100% Disabled Veteran': 'Wid/Vet/Dis',
    }[claims[0]]
    if (claims.length === 1 && type && tax.property_exemption_amount > 0) {
      const exemption = await emit('tax_exemption', 'tax_exemption_' + tax.tax_year, {
        tax_year: tax.tax_year,
        exemption_type: type,
        exemption_value: tax.property_exemption_amount,
      })
      if (!linked) await link('tax_has_exemptions', key, exemption)
      linked = true
    }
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
