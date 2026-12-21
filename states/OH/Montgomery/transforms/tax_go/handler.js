import { load } from 'cheerio'
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const pinPattern = /^[A-Z]\d{2} \d{5} \d{4}$/
const invalid =
  /\b(?:UNKNOWN|UNK|UNNAMED|NO NAME|NONAME|NONE|NULL|ADDRESS|SITUS|UNAVAILABLE|NOT ASSIGNED|UNASSIGNED|VACANT|UNDETERMINED|VARIOUS|MULTIPLE|TBD|EXEMPT|WITHHELD|REDACTED|NO SITE|N\/?A|TEST|P O BOX|PO BOX|PENDING)\b/
const directions = /^(?:N|E|S|W|NE|NW|SE|SW)$/
const suffixes =
  'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(
    ' ',
  )
function address(value) {
  const line = clean(value).toUpperCase()
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(
    line,
  )
  if (!m || invalid.test(line) || /^0+$|^-|-$/.test(m[3] || '') || /^9{5,}$/.test(m[1]))
    throw Error('Missing or placeholder property address')
  const words = m[2].split(' ')
  const post = directions.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.find((s) => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unknown street suffix or unit')
  words.pop()
  const pre = directions.test(words[0]) ? words.shift() : null
  if (
    !words.length ||
    words.some(
      (s) =>
        directions.test(s) || !/[A-Z]/.test(s) || /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Montgomery',
    state_code: 'OH',
    country_code: 'US',
  }
}
function rows($, table) {
  if (table.length !== 1) throw Error('Missing or duplicate record table')
  return table
    .children('tbody,thead,tfoot')
    .children('tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .children('td,th')
        .toArray()
        .map((td) => clean($(td).text())),
    )
    .filter((r) => r.some(Boolean))
}
function fields(data) {
  const pairs = data.filter((r) => r[0])
  if (pairs.some((r) => r.length !== 2) || new Set(pairs.map((r) => r[0])).size !== pairs.length)
    throw Error('Inconsistent record fields')
  return Object.fromEntries(pairs)
}
const base = 'https://go.mcohio.org/applications/treasurer/search/'
function table($, name) {
  const caption = $('caption').filter((i, e) => clean($(e).text()).startsWith(name))
  return rows($, caption.parent('table'))
}
function identify($, name, pin, year, summary) {
  if (!pinPattern.test(pin) || !/^20\d{2}$/.test(year)) throw invalidSourceRecord;
  if (name === 'saleshist') {
    // The separate history does not repeat the parcel number. Require both
    // the keyed link on this parcel and agreement with its most recent sale.
    const [header, latest, ...rest] = table($, 'Property sales history')
    if (
      header?.join('|') !== 'Sales date|Sales price' ||
      !latest ||
      latest[0] !== summary.date ||
      latest[1] !== summary.price ||
      [latest, ...rest].some((r) => r.length !== 2 || !r[0])
    )
      throw invalidSourceRecord;
    return summary
  }
  const selection = $('section[aria-labelledby=selected-parcel-heading]')
  if (
    clean(selection.find('td[width="30%"]').first().text()) !== 'Current Parcel ID: ' + pin ||
    selection.find('input[name=parid]').val() !== pin ||
    $('#selected-taxyear option[selected]').val() !== year
  )
    throw invalidSourceRecord;
  if (name !== 'master') return summary
  const parcel = fields(table($, 'Parcel details'))
  const site = address(parcel.Address)
  if (clean($('h2.section-heading').text()) !== 'Parcel summary for tax year ' + year)
    throw invalidSourceRecord;
  if (!modes.includes('saleshist')) return { site }
  const link = $('caption a[href^="saleshist.cfm"]')
  if (
    link.length !== 1 ||
    link.attr('href') !== 'saleshist.cfm?parid=' + encodeURIComponent(pin) + '&taxyr=' + year + '&own1='
  )
    throw invalidSourceRecord;
  const sale = fields(table($, 'Most recent sale').slice(1))
  if (!sale.Date || !sale.Price) throw invalidSourceRecord;
  return { site, date: sale.Date, price: sale.Price }
}
const modes = ['master']
function num(s) {
  if (s == null || s === '') return undefined
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)?(?:\.\d+)?$/.test(s) || !/\d/.test(s))
    throw Error('Invalid number')
  return Number(s.replace(/[$,]/g, ''))
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  async function document(name, request, title) {
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    const query = Object.entries(request.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'))
      .join('&')
    await emit('file', 'file_' + name, { name: title, original_url: request.url + '?' + query }, name)
  }
  async function emit(type, key, facts, ...names) {
    await writeJson(key, facts)
    for (const name of names)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + name)
  }
  function link(type, from, to) {
    return writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  }
  if (captures.length !== modes.length) throw invalidSourceRecord;
  let summary, pin, year
  const pages = {}
  for (const name of modes) {
    const request = captures.find((c) => c.name === name)?.request
    const q = request?.multiValueQueryString
    pin ??= q?.parid?.[0]
    year ??= q?.taxyr?.[0]
    if (
      request?.method !== 'GET' ||
      request.url !== base + name + '.cfm' ||
      q?.parid?.join() !== pin ||
      q.taxyr?.join() !== year ||
      q.own1?.length !== 1 ||
      q.own1[0] !== '' ||
      Object.keys(q).length !== 3
    )
      throw invalidSourceRecord;
    const $ = load(await readCapture(name))
    summary = identify($, name, pin, year, summary)
    pages[name] = $
    await document(name, request, 'Montgomery County Treasurer ' + pin + ' ' + year + ' ' + name)
  }
  const p = pages.master,
    site = summary.site
  const addressSources = ['master'],
    propertySources = pages.cama ? ['master', 'cama'] : ['master']
  const parcel = fields(table(p, 'Parcel details'))
  const legal = clean(
    table(p, 'Legal description')
      .map((r) => r[1])
      .join(' '),
  )
  const single = parcel.Class === 'R' && ['510', '511'].includes(parcel['Land use code'])
  const usage = { R: 'Residential', C: 'Commercial', I: 'Industrial', A: 'Agricultural' }[parcel.Class]
  const b = pages.cama ? fields(table(pages.cama, 'Dwelling information')) : {}
  const built = num(b['Year Built']),
    area = num(b['Square Feet']),
    totalArea = undefined
  if (built && (!Number.isInteger(built) || built < 1700 || built > new Date().getUTCFullYear() + 1))
    throw invalidSourceRecord;
  await emit(
    'property',
    'property',
    {
      parcel_identifier: pin,
      property_type: single ? 'SingleFamily' : 'LandParcel',
      property_legal_description_text: legal || null,
      property_usage_type: usage,
      property_structure_built_year: built || undefined,
      build_status: built ? 'Improved' : undefined,
      livable_floor_area: area ? String(area) : undefined,
      total_area: totalArea ? String(totalArea) : undefined,
    },
    ...propertySources,
  )
  await emit('normalized_address', 'normalized_address', site, ...addressSources)
  await link('property_has_address', 'property', 'normalized_address')
  await emit(
    'location',
    'location',
    { township: null, range: null, section: null, block: null },
    ...addressSources,
  )
  await link('property_has_location', 'property', 'location')
  for (const { name } of captures) await link('property_has_file', 'property', 'file_' + name)
  const [columns, ...current] = table(p, 'Current values')
  if (
    columns.join('|') !== 'Type|35%|100%' ||
    current.map((r) => r[0]).join('|') !== 'Land|Improvements|CAUV|Total' ||
    current.some((r) => r.length !== 3 || !r[1] || !r[2])
  )
    throw Error('Invalid Treasurer values')
  const [land, building, ag, market] = current.map((r) => num(r[2]))
  const [al, ab, , assessed] = current.map((r) => num(r[1]))
  if (land + building !== market || al + ab !== assessed) throw Error('Conflicting roll totals')
  const district = fields(table(p, 'Tax district'))
  await emit(
    'tax',
    'tax',
    {
      tax_year: Number(year),
      property_market_value_amount: market,
      property_assessed_value_amount: assessed,
      property_land_amount: land,
      property_building_amount: building,
      agricultural_valuation_amount: ag,
      millage_rate: num(district['Total rate']),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    },
    'master',
  )
  await link('property_has_tax', 'property', 'tax')
  await link('tax_has_file', 'tax', 'file_master')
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["cama","saleshist"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }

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
