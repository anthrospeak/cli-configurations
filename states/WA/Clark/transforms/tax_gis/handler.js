import * as cheerio from 'cheerio'
const url = 'https://gis.clark.wa.gov/gishome/property'
const query = (id) => ({ pid: ['FindSN'], account: [id] })
const clean = (s) => s.replace(/\s+/g, ' ').trim()
function account($, id) {
  const field = (label) => {
    const cells = $('td.picBasicInfo1').filter((_, el) => clean($(el).text()).startsWith(label + ':'))
    if (cells.length !== 1) throw Error('Missing or duplicate ' + label)
    return clean(cells.find('span.picBasicInfo2').first().text())
  }
  if (field('Property Identification Number') !== id || !/^[1-9]\d{0,8}$/.test(id))
    throw invalidSourceRecord;
  const site = field('Site Address').replace(/\s*\(\s*Situs Addresses\s*\)$/, '')
  const detail = $('td.picBasicInfo1').filter((_, el) =>
    clean($(el).text()).startsWith('Property Site Address'),
  )
  if (!site || detail.length !== 1 || clean(detail.find('span.picBasicInfo2').text()) !== site)
    throw invalidSourceRecord;
  return site
}
const upper = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const dirs = /^(N|E|S|W|NE|NW|SE|SW)$/
const suffixes = {
  ST: 'St',
  AVE: 'Ave',
  AV: 'Ave',
  BLVD: 'Blvd',
  RD: 'Rd',
  WAY: 'Way',
  CT: 'Ct',
  DR: 'Dr',
  PL: 'Pl',
  LN: 'Ln',
  LOOP: 'Loop',
  TER: 'Ter',
  PKWY: 'Pkwy',
  CIR: 'Cir',
  HWY: 'Hwy',
  TRL: 'Trl',
  PLZ: 'Plz',
  PATH: 'Path',
  SQ: 'Sq',
  ALY: 'Aly',
}
function address(line, city, zip, sub = '') {
  const raw = upper(line)
  const parts = /^([1-9]\d{0,5}[A-Z]?) (.+?) (\w+)(?: (?:UNIT |APT |STE |# ?)([A-Z\d-]+))?$/.exec(raw)
  if (!parts || !Object.hasOwn(suffixes, parts[3]))
    throw Error('Unrecognized Clark site street or number')
  const words = parts[2].split(' ')
  const dir = dirs.test(words[0]) ? words.shift() : null
  const name = words.join(' ')
  const unit = upper(sub).replace(/^(?:UNIT |APT |STE |# ?)/, '')
  if (
    (parts[4] && unit && parts[4] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    [parts[4], unit].some((v) => v && /^(?:N\/A|NONE|UNKNOWN|NULL|TBD|0+)$/.test(v))
  )
    throw invalidSourceRecord;
  const town = upper(city),
    postal = upper(zip)
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    words.some((w) => dirs.test(w)) ||
    /\b(?:UNKNOWN|NULL|TBD|NONE|UNASSIGNED|UNNAMED|UNIT|APT|STE|VACANT|MULTIPLE|NO ADDRESS|UNAVAILABLE)\b/.test(
      name + ' ' + town,
    ) ||
    (town && !/^[A-Z][A-Z '-]*$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  return {
    street_number: parts[1],
    street_pre_directional_text: dir,
    street_name: name,
    street_suffix_type: suffixes[parts[3]],
    street_post_directional_text: null,
    unit_identifier: parts[4] || unit || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Clark',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.slice(-4) && postal.length > 5 ? postal.slice(-4) : null,
  }
}
function evidence(input, id) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const q = req?.multiValueQueryString,
    expected = query(id)
  if (
    captures.length !== 1 ||
    captures[0].name !== 'account' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    throw invalidSourceRecord;
  const encoded = Object.entries(expected)
    .map(
      ([name, [value]]) =>
        name + '=' + encodeURIComponent(value).replaceAll("'", '%27').replaceAll('%20', '+'),
    )
    .join('&')
  if (input.captures.sourceUrl !== url + (url.endsWith('/property') ? '/' : '') + '?' + encoded)
    throw invalidSourceRecord;
  return req
}
function writers({ input, writeJson, writeRelationship }, req) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  async function base(property, site, label) {
    await writeJson('source_http_request', req)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.account,
    )
    await emit('property', property)
    await emit('normalized_address', site)
    await link('property_has_address', 'property', 'normalized_address')
    await emit('file', {
      name: label + ' ' + property.parcel_identifier,
      original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
    })
    await link('property_has_file', 'property', 'file')
  }
  return { base, link, emit }
}
async function assessment(emit, link, year, land, building, market, taxable, amount) {
  if (
    !Number.isInteger(year) ||
    year < 1900 ||
    year > new Date().getUTCFullYear() + 1 ||
    [land, building, market, taxable].some((x) => !Number.isFinite(x) || x < 0) ||
    Math.abs(land + building - market) > 0.01
  )
    throw invalidSourceRecord;
  const tax = {
    tax_year: year,
    property_land_amount: land,
    property_building_amount: building,
    property_market_value_amount: market,
    property_taxable_value_amount: taxable,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  if (amount != null) {
    if (!Number.isFinite(amount) || amount < 0) throw invalidSourceRecord;
    tax.yearly_tax_amount = amount
  }
  const key = await emit('tax', tax, 'tax_' + year)
  await link('property_has_tax', 'property', key)
  await link('tax_has_file', key, 'file')
}
async function mapPreparedRecord(ctx) {
  const req = ctx.input.captures.captures[0]?.request
  const id = req?.multiValueQueryString?.account?.[0]
  const { base, link, emit } = writers(ctx, evidence(ctx.input, id))
  const $ = cheerio.load(await ctx.readCapture('account'))
  const raw = account($, id)
  const parts = /^([^,]+), ([A-Z '-]+), WA (98\d{3}(?:-\d{4})?)$/.exec(raw)
  if (!parts) throw Error('Incomplete Clark property site')
  const site = address(parts[1], parts[2], parts[3])
  const field = (label) => {
    const cells = $('td.pic_tx_micro').filter((_, el) => clean($(el).text()) === label)
    if (cells.length > 1) throw Error('Multiple ' + label)
    return clean(cells.next('td').text())
  }
  const legal = clean(
    $('td.picBasicInfo1')
      .filter((_, el) => clean($(el).text()).startsWith('Abbreviated Description:'))
      .find('.picBasicInfo2')
      .text(),
  )
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal || null,
  }
  const zone = field('Zoning Designation - Codes')
  if (zone && !/^(none|no data|n\/a)$/i.test(zone)) property.zoning = zone
  const sub = field('Subdivision').replace(/ PDF$/, '')
  if (sub && !/^(none|no data|n\/a)$/i.test(sub)) property.subdivision = sub
  const code = field('DOR Land Use Code Info...')
  if (['11', '12', '13', '14'].includes(code)) property.property_usage_type = 'Residential'
  if (['53', '59'].includes(code)) property.property_usage_type = 'Commercial'
  await base(property, site, 'Clark County Property Information Center')
  const loc = /\bS(\d+),\s*T(\d+[NS]),\s*R(\d+[EW])\b/.exec(field('Section-Township-Range'))
  const plat = /\bLOT (\w+) (?:BLOCK|BLK) (\w+)$/.exec(legal)
  await emit('location', {
    section: loc?.[1] || null,
    township: loc?.[2] || null,
    range: loc?.[3] || null,
    block: plat?.[2] || null,
    lot: plat?.[1] || null,
  })
  await link('property_has_location', 'property', 'location')
  const money = (x) => {
    if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)\.\d\d$/.test(x)) throw Error('Invalid reported amount ' + x)
    return Number(x.replace(/[$,]/g, ''))
  }
  const headers = $('td.picSubjectNote b')
    .filter((_, el) => /Values for .* Taxes/.test(clean($(el).text())))
    .toArray()
  if (!headers.length) throw Error('Missing assessment years')
  const seen = new Set()
  for (const h of headers) {
    const m = /^(\d{4}) Values for (\d{4}) Taxes$/.exec(clean($(h).text()))
    if (!m || Number(m[1]) + 1 !== Number(m[2]) || seen.has(m[2])) throw Error('Conflicting tax years')
    seen.add(m[2])
    const lines = []
    for (const row of $(h).closest('tr').nextAll('tr').toArray()) {
      if ($(row).find('td.picSubjectNote').length) break
      const cells = $(row)
        .children('td')
        .toArray()
        .map((td) => clean($(td).text()))
      if (cells[0]) lines.push(cells)
    }
    const keys = [
      'Market Value as of January 1, ' + m[1],
      'Land Value',
      'Building Value',
      'Total Property',
      'Taxable Value Info...',
      'Total',
    ]
    if (keys.some((k, i) => lines[i]?.[0] !== k))
      throw Error('Unrecognized assessment table ' + JSON.stringify(lines.slice(0, 6)))
    await assessment(emit, link, Number(m[2]), ...[1, 2, 3, 5].map((i) => money(lines[i][1])))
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
