const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0000|9999)\d{4}-\d{2}-\d{4}\.\d{3}$/
const missing =
  /\b(?:REDACTED|VARIOUS|TEST|MISSING|X+|UNDETERMINED|NO PHYSICAL ADDRESS|UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(raw, city, zip, unit) {
  const line = clean(raw).replace(/\./g, '')
  const part =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  city = clean(city)
  zip = clean(zip)
  unit = clean(unit).replace(/^#\s*/, '')
  if (
    !part ||
    /^99999/.test(part[1]) ||
    missing.test(line) ||
    missing.test(city) ||
    missing.test(unit) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:APT|SUITE|UNIT|STE|N|S|E|W|NE|NW|SE|SW)\b/.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (unit && part[3] && unit !== part[3]) ||
    /^0+$/.test(part[3] || unit)
  )
    throw invalidSourceRecord;
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:RD|DR|LN|CT|AVE)\b/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) &&
      !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name) &&
      !(suffix === 'Hwy' && /^(?:US|NC) \d+[A-Z]?$/.test(name)))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Wilson',
    street_number: part[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: part[3] || unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  }
}

const endpoint = 'https://wilsonnc.devnetwedge.com/parcel/view/'
function physical(raw) {
  const m = /^(.+) NC(?: (\d{5}(?:-\d{4})?))?$/.exec(clean(raw))
  if (!m) throw Error('Missing physical address')
  const words = m[1].split(' '),
    possibilities = []
  for (let i = 2; i <= words.length; i++) {
    try {
      possibilities.push(street(words.slice(0, i).join(' '), words.slice(i).join(' '), m[2]))
    } catch {}
  }
  if (possibilities.length !== 1) throw Error('Ambiguous physical address')
  return possibilities[0]
}
function overview($, id, current) {
  const box = $('#Overview2')
  function label(key) {
    const e = box.find('.inner-label').filter((_, x) => clean($(x).text()) === key)
    if (e.length !== 1) throw Error('Missing or duplicate ' + key)
    return e.next()
  }
  const text = (k) => clean(label(k).text())
  const year = clean(label('TAX YEAR').children('span').text())
  if (
    !/^(?!0000|9999)\d{13}$/.test(id) ||
    text('PARCEL NUMBER') !== id.slice(0, 10) + '.' + id.slice(10) ||
    !/^20\d\d$/.test(year) ||
    clean($('title').text()) !== 'PARCEL DETAILS FOR ' + id ||
    !clean($('body').text()).includes('WILSON COUNTY PROPERTY TAX INQUIRY')
  )
    throw invalidSourceRecord;
  const years = box
    .find('.tax-year-dropdown a')
    .toArray()
    .map((x) => {
      const m = /^TAX YEAR (20\d\d)$/.exec(clean($(x).text()))
      if (!m || $(x).attr('href') !== '/parcel/view/' + id + '/' + m[1])
        throw invalidSourceRecord;
      return m[1]
    })
  if (
    !years.includes(year) ||
    new Set(years).size !== years.length ||
    (!current && years.some((y) => y > year))
  )
    throw invalidSourceRecord;
  const address = text('PHYSICAL ADDRESS')
  // Linked older rolls also use the abbreviated AV. Do not change the current situs.
  const historical = current && year < current.year
  const site = physical(historical ? address.replace(/ AV /, ' AVE ') : address)
  return { year, text, years, site }
}
function checkSite(site, next) {
  const pre = 'street_pre_directional_text',
    post = 'street_post_directional_text'
  // Old rolls sometimes move the sole compass direction across the street.
  // Require agreement on every other field including the city and unit.
  if (
    site.city_name &&
    site.city_name === next.city_name &&
    !site[pre] &&
    site[post] &&
    !next[post] &&
    next[pre] === site[post] &&
    Object.keys(site).every((k) => k === pre || k === post || site[k] === next[k])
  )
    return
  for (const key in site) {
    // A linked older roll can lack a directional. Never accept a different
    // directional, street, number or unit. The current roll alone supplies situs.
    if (
      (key === 'street_pre_directional_text' || key === 'street_post_directional_text') &&
      !next[key] &&
      site[key] &&
      site.city_name &&
      site.city_name === next.city_name
    )
      continue
    if (
      site[key] !== next[key] &&
      (!['city_name', 'postal_code', 'plus_four_postal_code'].includes(key) || (site[key] && next[key]))
    )
      throw invalidSourceRecord;
  }
}

function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source
    if (!used.has(source)) {
      const cap = caps.find((c) => c.name === source)
      if (!cap) throw Error('Missing ' + source)
      await writeJson(req, cap.request)
      used.add(source)
    }
    await link(type + '_has_source_http_request', key, req)
  }
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  function verify(id) {
    if (
      !/^\d{13}$/.test(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
        (x) => x != null && x.replace(/[-.]/g, '') !== id,
      )
    )
      throw invalidSourceRecord;
  }
  function finish() {
    if (used.size !== caps.length) throw Error('Unexpected or repeated source')
  }
  return { caps, link, put, cite, verify, finish }
}

import { load } from 'cheerio'
function cells($, table, headers) {
  const get = (tr, tag) =>
    $(tr)
      .children(tag)
      .toArray()
      .map((td) => clean($(td).text()))
  const rows = table.find('tbody tr').toArray()
  if (!rows.length) return []
  if (table.length !== 1 || get(table.find('thead tr').first(), 'th').join('|') !== headers)
    throw Error('Changed table ' + headers)
  return rows.map((tr) => {
    const values = get(tr, 'td')
    if (headers.startsWith('BOOK & PAGE|'))
      values[4] = $(tr).children('td').eq(4).text().split(/\r?\n/).map(clean).filter(Boolean).join(';')
    if (
      headers.startsWith('LEGAL DESCRIPTION|') &&
      values.length === 1 &&
      $(tr).children('td').attr('colspan') === '6'
    )
      return [...values, '', '', '', '', '']
    if (values.length !== headers.split('|').length) throw Error('Incomplete ' + headers)
    return values
  })
}
function amount(s) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s)) throw Error('Invalid amount ' + s)
  return Number(s.replace(/[$,]/g, ''))
}
async function record(helpers) {
  const { caps, link, put, cite, verify, finish } = context(helpers)
  const req = caps.find((c) => c.name === 'parcel')?.request
  if (!req?.url.startsWith(endpoint)) throw Error('Unexpected property page')
  const id = req.url.slice(endpoint.length).split('/')[0]
  verify(id)
  async function read(name, current) {
    const request = caps.find((c) => c.name === name)?.request
    if (request?.method !== 'GET' || Object.keys(request.multiValueQueryString || {}).length)
      throw Error('Invalid roll request')
    const $ = load(await helpers.readCapture(name))
    const info = overview($, id, current)
    if (
      request.url !== endpoint + id + '/' + info.year &&
      !(name === 'parcel' && request.url === endpoint + id)
    )
      throw invalidSourceRecord;
    return { $, ...info }
  }
  const main = await read('parcel')
  const { $, text, site } = main
  const pin = text('PARCEL NUMBER').replace(/^(\d{4})(\d{2})(\d{4})/, '$1-$2-$3')
  const legal = cells(
    $,
    $('#Legal2 table'),
    'LEGAL DESCRIPTION|SUBDIVISION NAME|BLOCK|LOT|PLAT BOOK|PLAT PAGE',
  )
  const description =
    legal
      .map((r) => r[0])
      .filter(Boolean)
      .join(' ') || null
  const zones = [
    ...new Set(
      cells($, $('#Zoning1 table'), 'CODE|CLASSIFICATION')
        .map((r) => r[0])
        .filter(Boolean),
    ),
  ]
  const buildings = $('[id^="Structures1"]')
    .toArray()
    .map((e) => {
      const table = $(e).find('table').first()
      if (!table.length) return null
      const headings = table
        .find('thead th')
        .toArray()
        .map((x) => clean($(x).text()))
        .join('|')
      if (!/^PROPERTY CLASS\|DESCRIPTION\|TOTAL FINISHED AREA(?:\|YEAR BUILT)?$/.test(headings))
        throw invalidSourceRecord;
      const rows = cells($, table, headings)
      if (rows.length !== 1) throw invalidSourceRecord;
      const [kind, name, area, year] = rows[0]
      return {
        kind,
        name,
        area: area ? amount(area) : null,
        year: /^(?:1[6-9]|20)\d\d$/.test(year) ? +year : null,
        details: clean($(e).text()),
      }
    })
    .filter(Boolean)
  const primary = buildings.filter((b) => !/^OUTBUILDINGS/.test(b.name))
  const property = {
    parcel_identifier: pin,
    property_type: buildings.length ? 'Building' : 'LandParcel',
    property_legal_description_text: description,
  }
  if (zones.length) property.zoning = zones.join(', ')
  if (legal.length === 1 && legal[0][1]) property.subdivision = legal[0][1]
  const kinds = [...new Set(primary.map((b) => b.kind.split(' - ')[1]))]
  const usage = {
    RESIDENTIAL: 'Residential',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
    AGRICULTURAL: 'Agricultural',
  }[kinds.length === 1 ? kinds[0] : !kinds.length ? text('CLASS').split(' - ')[1] : '']
  if (usage) property.property_usage_type = usage
  if (buildings.length) property.build_status = 'Improved'
  if (primary.length === 1) {
    const b = primary[0]
    if (b.year) property.property_structure_built_year = b.year
    if (b.name === 'MH-DOUBLE WIDE') {
      property.property_type = 'ManufacturedHome'
      property.structure_form = 'ManufacturedHousingMultiWide'
    }
    if (b.name === 'MODULAR') property.structure_form = 'Modular'
    if (/^SFR-/.test(b.name)) {
      property.property_type = 'SingleFamily'
      property.number_of_units = 1
    }
    if (b.area > 0 && usage === 'Residential') {
      property.livable_floor_area = String(b.area)
      const conditioned = /FORCED HOT AIR W\/ AC ([\d,]+) SQUARE FT/.exec(b.details)
      if (conditioned && amount(conditioned[1]) === b.area) property.area_under_air = String(b.area)
    }
  }
  await put('property', property)
  await put('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const lotNumber = legal.length === 1 && (legal[0][3] || /^LOT ([A-Z0-9-]+)\b/.exec(description)?.[1])
  {
    await put('location', {
      lot: lotNumber || null,
      block: legal.length === 1 ? legal[0][2] || null : null,
      township: null,
      section: null,
      range: null,
    })
    await link('property_has_location', 'property', 'location')
  }
  await put('file', { name: 'Wilson County tax inquiry ' + id, original_url: req.url })
  await link('property_has_file', 'property', 'file')

  return { main, read, link, put, cite, finish, pin, primary, property }
}
function marketRows($) {
  const map = new Map()
  for (const [year, land, building, total] of cells(
    $,
    $('#CamaTotalValue1 table'),
    'YEAR|MARKET LAND|MARKET BUILDING|MARKET TOTAL',
  )) {
    if (!/^20\d\d$/.test(year) || map.has(year) || amount(land) + amount(building) !== amount(total))
      throw invalidSourceRecord;
    map.set(year, {
      tax_year: +year,
      property_land_amount: amount(land),
      property_building_amount: amount(building),
      property_market_value_amount: amount(total),
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
  }
  return map
}
function annual(info, markets) {
  const { $, text, year } = info
  const row = markets.get(year) || {
    tax_year: +year,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  const market = amount(text('FULL MARKET VALUE')),
    assessed = amount(text('ASSESSED VALUE')),
    exempt = amount(text('EXEMPTION/EXCLUSION')),
    deferred = amount(text('DEFERRED'))
  // The market table rounds the components separately to hundreds. The
  // overview supplies exact full market and assessed dollar amounts.
  if (row.property_market_value_amount != null && Math.abs(market - row.property_market_value_amount) > 100)
    throw invalidSourceRecord;
  if (market - deferred - exempt !== assessed && !(text('CLASS') === 'F - FULLY EXEMPT' && assessed === 0))
    throw Error('Conflicting assessment')
  const billed = $('#Billing1 tbody tr').filter((_, x) => clean($(x).children('th').text()) === 'TAX BILLED')
  if (billed.length !== 1) throw Error('Missing annual levy')
  const levy = amount(clean(billed.children('td').text()))
  const rate = amount(text('TAX RATE'))
  if (rate > 0 && assessed > 0 && Math.abs((assessed * rate) / 100 - levy) < 0.03)
    row.millage_rate = Number((rate * 10).toFixed(6))
  Object.assign(row, {
    property_market_value_amount: market,
    property_assessed_value_amount: assessed,
    property_exemption_amount: exempt,
    yearly_tax_amount: levy,
  })
  const districts = []
  for (const tr of $('#taxing-bodies-table tbody tr').toArray()) {
    const t = $(tr)
      .children('td')
      .toArray()
      .map((x) => clean($(x).text()))
    if (t[0] === 'TOTAL' || !t[0] || !amount(t[1])) continue
    const type =
      t[0] === 'COUNTY OF WILSON'
        ? 'County'
        : /FIRE DIST| FD$/.test(t[0])
          ? 'Fire District'
          : /^(?:CITY|TOWN) OF /.test(t[0])
            ? 'Municipal'
            : null
    districts.push([t[0], type])
  }
  return { row, districts }
}
async function mapPreparedRecord(helpers) {
  const { main, read, put, link, cite, finish } = await record(helpers)
  const market = marketRows(main.$)

  // Payment history includes interest and flat fees. Use only Tax Billed from each linked roll.
  for (const year of new Set([main.year, ...main.years, ...market.keys()])) {
    const source = year === main.year || !main.years.includes(year) ? 'parcel' : 'roll' + year
    const info = source === 'parcel' ? main : await read(source, main)
    if (source !== 'parcel' && info.year !== year) throw invalidSourceRecord;
    checkSite(main.site, info.site)
    const { row, districts } =
      info.year === year ? annual(info, market) : { row: market.get(year), districts: [] }
    const key = await put('tax', row, source, 'tax_' + year)
    if (source !== 'parcel' && market.has(year)) await cite('tax', key, 'parcel')
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file')
    // Both authority links are singletons in this group.
    if (year === main.year && districts.some(([name]) => name === 'COUNTY OF WILSON')) {
      const auth = await put('tax_authority', {
        authority_name: 'COUNTY OF WILSON',
        authority_category: 'County',
        authority_account_identifier: null,
      })
      await link('property_has_tax_authority', 'property', auth)
      await link('tax_has_authority', key, auth)
    }
    if (row.property_exemption_amount > 0) {
      const relief = await put(
        'tax_exemption',
        { exemption_value: row.property_exemption_amount, tax_year: +year },
        source,
        'tax_exemption_' + year,
      )
      await link('tax_has_exemptions', key, relief)
    }
  }
  finish()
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
