const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{8}[A-Z0-9]{0,4}$/
const missing =
  /\b(?:UNK|UNKNOWN|UNASSIGNED|UNNAMED|VACANT|TBD|NONE|NULL|NA|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|UNAVAILABLE)\b/
const suffixes =
  'Rd St Ave Blvd Cir Dr Pkwy Ln Way Pl Ter Ct Pt Trl Loop Trce Run Path Aly Cv Xing Sq Ext Hts Rdg Bnd Row Grv Mnr Crk Gln Walk Pike Park Hwy'.split(
    ' ',
  )
function street(raw, city = null, zip = null) {
  const line = clean(raw).replace(/\./g, '')
  const match =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (
    !match ||
    missing.test(line) ||
    (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || missing.test(city))) ||
    (zip !== null && !/^(?!00000|99999)\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw Error('Missing or invalid physical address')
  const parts = match[2].split(' ')
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.length > 1 && suffixes.find((x) => x.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|AND|OR|PO BOX)\b/.test(name) ||
    (!suffix && !/^(?:(?:US|NC) )?HWY \d+[A-Z]?$/.test(name)) ||
    (suffix && /\b\d+\b/.test(name) && !/^((?:US|NC) )?HWY \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    county_name: 'Union',
    state_code: 'NC',
    street_number: match[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: match[3] || null,
    route_number: null,
    city_name: city,
    postal_code: zip?.slice(0, 5) ?? null,
    plus_four_postal_code: zip?.split('-')[1] ?? null,
  }
}

const endpoint = 'https://unionnc.devnetwedge.com/parcel/view/'
function overview($, id) {
  const box = $('#Overview2')
  function label(name) {
    const e = box.find('.inner-label').filter((_, x) => clean($(x).text()) === name)
    if (e.length !== 1) throw Error('Missing or repeated ' + name)
    return e.next()
  }
  const year = clean(label('TAX YEAR').children('span').text())
  if (
    !parcelPattern.test(id) ||
    clean(label('PARCEL NUMBER').text()) !== id ||
    !/^20\d\d$/.test(year) ||
    !clean(box.find('h2').text()).includes('UNION COUNTY - PROPERTY INFORMATION') ||
    clean($('title').text()) !== 'PARCEL DETAILS FOR ' + id
  )
    throw invalidSourceRecord;
  const text = (name) => clean(label(name).text())
  const raw = text('PHYSICAL ADDRESS')
  const end = /^(.+) NC (\d{5}(?:-\d{4})?)$/.exec(raw)
  if (!end) throw Error('Missing Union physical city/state/ZIP')
  const parts = end[1].split(' ')
  const possibilities = []
  for (let i = 2; i < parts.length; i++) {
    const city = parts.slice(i).join(' ')
    if (/^(?:UNIT|APT|STE|SUITE|N|S|E|W|NE|NW|SE|SW)\b/.test(city)) continue
    try {
      possibilities.push(street(parts.slice(0, i).join(' '), city, end[2]))
    } catch {}
  }
  if (possibilities.length !== 1) throw Error('Missing or ambiguous physical address')
  return { text, year: +year, address: possibilities[0] }
}

function context({ input, writeJson, writeRelationship }) {
  const list = input.captures.captures
  if (list?.length !== 1 || list[0].name !== 'parcel' || list[0].request.method !== 'GET')
    throw invalidSourceRecord;
  const request = list[0].request
  function verify(id) {
    if (
      !parcelPattern.test(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
        (x) => x != null && x !== id,
      )
    )
      throw invalidSourceRecord;
  }
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function put(type, data, name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  async function property(data, address, fileName) {
    await writeJson('source_http_request', request)
    const route = /^(?:(?:US|NC) )?HWY (\d+[A-Z]?)$/.exec(address.street_name)
    if (route) address.route_number = route[1]
    await put('normalized_address', address)
    await put('property', data)
    await link('property_has_address', 'property', 'normalized_address')
    const legal = data.property_legal_description_text || ''
    await put('location', {
      township: null,
      range: null,
      section: null,
      block: /\b(?:BLK|BLOCK) ([A-Z0-9-]+)/.exec(legal)?.[1] ?? null,
      lot: /(?:^#|\bLOT )([A-Z0-9-]+)/.exec(legal)?.[1] ?? null,
    })
    await link('property_has_location', 'property', 'location')
    if (fileName) {
      await put('file', {
        name: fileName,
        original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
      })
      await link('property_has_file', 'property', 'file')
    }
  }
  return { request, verify, link, put, property }
}

import { load } from 'cheerio'
function amount(raw) {
  const s = clean(raw)
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s))
    throw Error('Missing or invalid tax value')
  return Number(s.replace(/[$,]/g, ''))
}
function histories($, year, text) {
  const byYear = new Map()
  function table(selector, header, consume) {
    const t = $(selector + ' table')
    const values = (nodes) => nodes.toArray().map((n) => clean($(n).text()))
    if (t.length !== 1 || values(t.find('thead th')).join('|') !== header)
      throw Error('Unexpected ' + selector + ' columns')
    const seen = new Set()
    for (const tr of t.find('tbody tr').toArray()) {
      const [y, ...cells] = values($(tr).children('td'))
      if (
        !/^(?:19|20)\d{2}$/.test(y) ||
        seen.has(y) ||
        +y > year ||
        cells.length !== header.split('|').length - 1
      )
        throw invalidSourceRecord;
      seen.add(y)
      if (!byYear.has(y))
        byYear.set(y, {
          tax_year: +y,
          property_building_amount: null,
          monthly_tax_amount: null,
          period_start_date: null,
          period_end_date: null,
        })
      consume(byYear.get(y), cells)
    }
    if (!seen.has(String(year))) throw invalidSourceRecord;
  }
  for (const [name, key] of [
    ['ASSESSED', '#Assessments1'],
    ['MARKET', '#MarketTotalValue1'],
  ]) {
    table(key, 'YEAR|' + name + ' LAND|' + name + ' BUILDING|' + name + ' TOTAL', (row, cells) => {
      const [land, building, total] = cells.map(amount)
      if (land + building !== total) throw Error('Inconsistent ' + name + ' roll')
      if (name === 'MARKET') row.property_market_value_amount = total
      else
        Object.assign(row, {
          property_land_amount: land,
          property_building_amount: building,
          property_assessed_value_amount: total,
        })
    })
  }
  table(
    '#PaymentHistory1',
    'TAX YEAR|TOTAL DUE|TOTAL PAID|AMOUNT UNPAID|DATE PAID',
    (row, cells) => {
      const [due, paid, unpaid] = cells.slice(0, 3).map(amount)
      if (Math.abs(due - paid - unpaid) > 0.005) throw Error('Conflicting tax balances')
      row.yearly_tax_amount = due
    },
  )
  const current = byYear.get(String(year))
  const exemption = amount(text('EXEMPTION/EXCLUSION'))
  const taxable = amount(text('ASSESSED VALUE'))
  const rate = amount(text('TAX RATE'))
  if (
    current.property_market_value_amount !== amount(text('FULL MARKET VALUE')) ||
    current.property_assessed_value_amount - exemption !== taxable
  )
    throw invalidSourceRecord;
  current.property_exemption_amount = exemption
  current.property_taxable_value_amount = taxable
  // History shows total due, which may include fees. Prefer the explicit tax amount.
  current.yearly_tax_amount = amount(text('TOTAL TAX'))
  const billed = $('#Billing2 tbody tr').filter(
    (_, tr) => clean($(tr).children('th').text()) === 'TAX BILLED',
  )
  if (billed.length !== 1 || amount(billed.children('td').text()) !== current.yearly_tax_amount)
    throw invalidSourceRecord;
  const relief = $('#ExclusionsUnion tbody tr')
    .toArray()
    .map((tr) => amount($(tr).children('td').last().text()))
  if (relief.reduce((a, b) => a + b, 0) !== exemption) throw Error('Conflicting exclusion amount')
  if (
    rate > 0 &&
    taxable > 0 &&
    Math.abs((taxable * rate) / 100 - current.yearly_tax_amount) < 0.01
  )
    current.millage_rate = Number((rate * 10).toFixed(6))
  return Array.from(byYear.values()).sort((a, b) => b.tax_year - a.tax_year)
}
async function mapPreparedRecord(helpers) {
  const { request, verify, property, put, link } = context(helpers)
  if (!request.url.startsWith(endpoint)) throw Error('Unexpected tax source')
  const id = request.url.slice(endpoint.length).split('/')[0]
  verify(id)
  const $ = load(await helpers.readCapture('parcel'))
  const { text, year, address } = overview($, id)
  if (request.url !== endpoint + id && request.url !== endpoint + id + '/' + year)
    throw invalidSourceRecord;
  const legal = $('#Legal1 tbody tr')
    .toArray()
    .map((x) => clean($(x).children('td').first().text()))
    .filter(Boolean)
    .join(' ')
  const records = $('#Structures1 table').filter(
    (_, x) => clean($(x).find('th').last().text()) === 'YEAR BUILT',
  )
  const info = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: records.length ? 'Building' : 'LandParcel',
  }
  if (records.length === 1) {
    const built = clean(records.find('tbody tr td').last().text())
    if (/^(?:1[6-9]|20)\d\d$/.test(built) && +built <= year)
      info.property_structure_built_year = +built
    info.build_status = 'Improved'
    const style = clean($('#Structures1').text())
    if (/\b(?:DOUBLE|SINGLE) WIDE MOBILE HOME\b/.test(style)) {
      info.property_type = 'ManufacturedHome'
      info.structure_form = /DOUBLE WIDE MOBILE HOME/.test(style)
        ? 'ManufacturedHousingMultiWide'
        : 'ManufacturedHousingSingleWide'
    }
  }
  const usage = {
    RESIDENTIAL: 'Residential',
    FARM: 'Agricultural',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
  }[text('CLASS').split(' - ')[1]]
  if (usage) info.property_usage_type = usage
  const taxes = histories($, year, text)
  await property(info, address, 'Union County Property Tax Inquiry ' + id)
  await put('tax_authority', {
    authority_name: 'Union County',
    authority_category: 'County',
    authority_account_identifier: null,
  })
  await link('property_has_tax_authority', 'property', 'tax_authority')
  for (const row of taxes) {
    const key = await put('tax', row, 'tax_' + row.tax_year)
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file')
    if (row.tax_year === year) {
      await link('tax_has_authority', key, 'tax_authority')
      if (row.property_exemption_amount > 0) {
        await put('tax_exemption', {
          exemption_value: row.property_exemption_amount,
          tax_year: year,
          taxable_value_amount: row.property_taxable_value_amount,
        })
        await link('tax_has_exemptions', key, 'tax_exemption')
      }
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
