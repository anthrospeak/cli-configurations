const pages = ['summary', 'value_history', 'payment_details']
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const directions = /^(N|E|S|W|NE|SE|SW|NW)$/
const suffixes =
  'St Ave Blvd Rd Dr Ct Pl Pkwy Ln Ter Cir Way Aly Hwy Trl Sq Run Pike Pt Vw Path Walk Hl Rdg Row Park'.split(
    ' ',
  )
const unknown =
  /\b(?:UNKNOWN|UNK|UNDEFINED|NOT ASSIGNED|NOT APPLICABLE|NONAME|NO STREET|NOT KNOWN|NOT PROVIDED|UNDEVELOPED|NO NUMBER|SITUS|UNIDENTIFIED|NULL|NONE|TBD|TEST|PENDING|UNASSIGNED|UNNAMED|UNAVAILABLE|NO NAME|NO ADDRESS|NO SITUS|ADDRESS|UNDETERMINED|NOT AVAILABLE|VARIOUS|MULTIPLE|VACANT|NA|PO BOX|N A)\b/

function site(line, city = null, zip = null) {
  const value = clean(line).toUpperCase()
  const match =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9'. -]+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      value,
    )
  if (!match || unknown.test(value) || (match[3] && !/[A-Z1-9]/.test(match[3])))
    throw Error('Invalid property address')
  const words = match[2].split(' ')
  const post = directions.test(words.at(-1)) ? words.pop() : null
  const end = words.pop()
  const suffix =
    { AV: 'Ave', WY: 'Way', LA: 'Ln', HILL: 'Hl', RIDGE: 'Rdg', VIEW: 'Vw' }[end] ||
    suffixes.find((s) => s.toUpperCase() === end)
  const pre = directions.test(words[0]) ? words.shift() : null
  if (
    !suffix ||
    !words.length ||
    words.some(
      (w) => !/[A-Z]/.test(w) || directions.test(w) || /^(?:APT|UNIT|STE|SUITE|LOT|BLDG)$/.test(w),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: match[1],
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: match[3] || null,
    route_number: null,
    city_name: city,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Hamilton',
    state_code: 'OH',
    country_code: 'US',
  }
}

const origin = 'https://wedge.hcauditor.org'
const titles = {
  summary: 'Property Summary',
  appraisal: 'Appraisal Information',
  transfers: 'Transfer History',
  value_history: 'Value History',
  payment_details: 'Payment Details',
}
const text = (s) =>
  clean(
    s
      .replace(/<[^>]*>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&nbsp;/g, ' '),
  )

function header(html, page) {
  const values = {}
  for (const [, k, v] of html.matchAll(/<dt\b[^>]*>([^<]+)<\/dt>\s*<dd>([^<]*)<\/dd>/g)) {
    if (Object.hasOwn(values, k)) throw Error('Duplicate parcel header')
    values[k] = text(v)
  }
  const pin = values['Parcel ID']
  const year = /^(20\d\d) Payable 20\d\d$/.exec(values['Tax Year'])?.[1]
  if (
    !/[1-9]/.test(pin?.slice(0, 13)) ||
    !/^\d{3}-\d{4}-\d{4}-\d{2}$/.test(pin) ||
    !year ||
    !html.includes('<title>' + titles[page] + ' | ' + pin + ' | ' + year + '</title>')
  )
    throw invalidSourceRecord;
  const full = pin.replaceAll('-', '')
  const path = '/view/re/' + full + '/' + year + '/'
  if (!html.includes('href="' + path + page + '" aria-current="page"'))
    throw Error('Incorrect Auditor page')
  return { id: '0' + full.slice(0, 11), path, year: Number(year), address: site(values.Address) }
}

function writer({ input, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function source(key) {
    const request = input.captures.captures.find((c) => c.name === key)?.request
    if (request?.method !== 'GET') throw Error('Missing source request')
    await writeJson('source_http_request_' + key, request)
    await link(
      'source_http_request_has_source_document',
      'source_http_request_' + key,
      input.capture_documents[key],
    )
    return request
  }
  async function emit(type, name, data, ...sources) {
    await writeJson(name, data)
    for (const key of sources)
      await link(type + '_has_source_http_request', name, 'source_http_request_' + key)
  }
  return { link, source, emit }
}

function table(html, title, required = true) {
  const found = [...html.matchAll(/<caption>\s*([^<]+?)\s*<\/caption>([\s\S]*?)<\/table>/g)].filter(
    (m) => text(m[1]) === title,
  )
  if (found.length !== 1) {
    if (!found.length && !required) return []
    throw Error('Expected one table: ' + title)
  }
  const body = found[0][2].split('<tbody>')[1]?.split('</tbody>')[0]
  if (!body) throw Error('Missing table body')
  return [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map((row) =>
    [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].map((cell) => text(cell[1])),
  )
}

function amount(value) {
  if (value == null || value === '') return undefined
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value))
    throw Error('Invalid numeric field: ' + value)
  return Number(value.replace(/[$,]/g, ''))
}

async function mapPreparedRecord(ctx) {
  const { link, source, emit } = writer(ctx)
  const html = {}
  let primary
  if (ctx.input.captures.captures.length !== pages.length) throw invalidSourceRecord;
  for (const page of pages) {
    const key = page.replace('_', '')
    const request = await source(key)
    html[page] = await ctx.readCapture(key)
    const info = header(html[page], page)
    if (
      request.url !== origin + info.path + page ||
      request.multiValueQueryString ||
      (primary && JSON.stringify(primary) !== JSON.stringify(info))
    )
      throw Error('Conflicting parcel evidence')
    primary = info
    await emit(
      'file',
      'file_' + key,
      { name: titles[page] + ' ' + info.id, original_url: request.url },
      key,
    )
  }
  const { id, address, year } = primary
  const pageKeys = pages.map((p) => p.replace('_', ''))
  const details = Object.fromEntries(
    [
      ...html.summary.matchAll(
        /<div class="font-bold">([^<]+)<\/div>\s*<div class="pl-2">([^<]*)<\/div>/g,
      ),
    ].map((m) => [text(m[1]), text(m[2])]),
  )
  const summary = Object.fromEntries(table(html.summary, 'Appraisal/Sales Summary'))
  const built = amount(summary['Year Built'])
  const single = /^510 - SINGLE FAMILY DWLG$/.test(details['Auditor Land Use'])
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: details['Property Description'] || null,
    property_structure_built_year: built >= 1700 && built <= year + 1 ? built : undefined,
    build_status: built >= 1700 && built <= year + 1 ? 'Improved' : undefined,
    property_usage_type: single ? 'Residential' : undefined,
    number_of_units: single ? 1 : undefined,
  }
  await emit('normalized_address', 'normalized_address', address, ...pageKeys)
  async function emitProperty(...sources) {
    await emit('property', 'property', property, ...sources)
    await link('property_has_address', 'property', 'normalized_address')
    await emit('location', 'location', location, 'summary')
    await link('property_has_location', 'property', 'location')
    for (const key of pageKeys) await link('property_has_file', 'property', 'file_' + key)
  }
  const legal = property.property_legal_description_text || ''
  const location = { township: null, range: null, section: null, block: null }
  const lot = /\bLOT (\d+[A-Z]?)\b/.exec(legal)
  if (lot && !/\b(?:PT|PART|LOTS|AND)\b|&/.test(legal) && legal.match(/\bLOT\b/g).length === 1) {
    location.lot = lot[1]
    location.block = /\bBL(?:K)? ([A-Z0-9]+)$/.exec(legal)?.[1] || null
  }

  await emitProperty('summary')
  const values = Object.fromEntries(table(html.summary, 'Tax/Credit/Value Summary'))
  const current = {
    tax_year: year,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
    property_assessed_value_amount: amount(details['Assessed Value']),
    millage_rate: amount(details['Effective Tax Rate']),
    yearly_tax_amount: amount(details['Total Tax']),
    property_market_value_amount: amount(values['Market Total Value']),
    property_land_amount: amount(values['Market Land Value']),
    property_building_amount: amount(values['Market Improvement Value']) ?? null,
    property_exemption_amount: amount(values['Exempt Value']),
    agricultural_valuation_amount: amount(values['CAUV Value']),
  }
  if (
    current.property_market_value_amount == null ||
    current.property_building_amount == null ||
    current.property_land_amount + current.property_building_amount !==
      current.property_market_value_amount
  )
    throw Error('Invalid summary market values')
  const taxable = Object.fromEntries(table(html.payment_details, 'Taxable Value'))
  const total = amount(taxable.Total)
  if (total != null) {
    if (amount(taxable.Land) + amount(taxable.Improvements) !== total)
      throw invalidSourceRecord;
    current.property_taxable_value_amount = total
  }
  const rows = [
    { tax: current, sources: total == null ? ['summary'] : ['summary', 'paymentdetails'] },
  ]
  for (const row of table(html.value_history, 'Value History')) {
    if (
      row.length !== 7 ||
      !/^\d{4}$/.test(row[0]) ||
      Number(row[0]) > year ||
      Number(row[0]) < 1800
    )
      throw invalidSourceRecord;
    const tax = {
      tax_year: Number(row[0]),
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
      property_land_amount: amount(row[2]),
      property_building_amount: amount(row[3]) ?? null,
      property_market_value_amount: amount(row[4]),
      agricultural_valuation_amount: amount(row[5]),
    }
    if (
      tax.property_market_value_amount == null ||
      tax.property_building_amount == null ||
      tax.property_land_amount + tax.property_building_amount !== tax.property_market_value_amount
    )
      throw invalidSourceRecord;
    if (
      tax.tax_year === year &&
      Object.keys(tax).every((k) => tax[k] === current[k]) &&
      !rows[0].sources.includes('valuehistory')
    )
      rows[0].sources.push('valuehistory')
    else rows.push({ tax, sources: ['valuehistory'] })
  }
  for (const [i, row] of rows.entries()) {
    const name = 'tax_' + (i + 1)
    await emit('tax', name, row.tax, ...row.sources)
    await link('property_has_tax', 'property', name)
    for (const key of row.sources) await link('tax_has_file', name, 'file_' + key)
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('t')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
