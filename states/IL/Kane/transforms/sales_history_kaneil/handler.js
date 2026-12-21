const pinPattern = /^(?!0{10}$)\d{10}$/
const clean = (s) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : '')
function siteAddress(line, city, state, zip) {
  const bad =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NO ADDRESS|NOT AVAILABLE|NO SITUS|UNAVAILABLE|NO NAME|NONE|NULL|UNDETERMINED|NOT ASSIGNED|UNDEVELOPED|WITHHELD|REDACTED|PENDING|PLACEHOLDER|NA|MISSING|CONFIDENTIAL|PO BOX)\b/
  const site = clean(line).replaceAll('.', '')
  city = clean(city)
  const m =
    /^((?:0*[1-9]\d*[A-Z]?|\d{1,3}[NSEW]\d{3,4})) (.+?)(?: (?:#\s*|UNIT |APT |STE |SUITE )([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      site,
    )
  if (
    !m ||
    bad.test(site) ||
    bad.test(city) ||
    !/^([A-Z][A-Z '-]+)$/.test(city) ||
    clean(state) !== 'IL' ||
    !/^60\d{3}(-\d{4})?$/.test(clean(zip))
  )
    throw invalidSourceRecord;
  const parts = m[2].split(' '),
    dir = /^(N|NE|NW|S|SE|SW|E|W)$/
  const pre = dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const full = {
    STREET: 'ST',
    LANE: 'LN',
    AVENUE: 'AVE',
    ROAD: 'RD',
    COURT: 'CT',
    PLACE: 'PL',
    DRIVE: 'DR',
    CIRCLE: 'CIR',
    BOULEVARD: 'BLVD',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    TRAIL: 'TRL',
  }
  const suffixes =
    'St Ln Ave Rd Ct Pl Dr Cir Blvd Pkwy Ter Trl Sq Way Path Walk Run Loop Xing Pt Trce Plz Hwy Aly Row Hts Grv Gln Rdg Cv Crk Mnr Park'.split(
      ' ',
    )
  const last = parts.at(-1)
  const suffix = suffixes.find((x) => x.toUpperCase() === (full[last] || last))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  const route = /^(?:IL |US |STATE )?(?:ROUTE|RTE|HWY) (\d+[A-Z]?)$/.exec(name)
  if (
    (!suffix && !route) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    dir.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT|REAR|FL|AND|OR|FLOOR|RD|DR|LN|AVE|BLVD|CT|PL|STREET|ROAD|DRIVE)\b/.test(
      name,
    ) ||
    (!route && /\b\d+\b/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'IL',
    county_name: 'Kane',
    city_name: city,
    postal_code: clean(zip).slice(0, 5),
    plus_four_postal_code: clean(zip).split('-')[1] || null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: route?.[1] || null,
  }
}

const root = 'https://kaneil.devnetwedge.com/parcel/view/'
function overview($, id, prior = false) {
  const box = $('#Overview1')
  function field(label) {
    const x = box.find('.inner-label').filter((_, el) => clean($(el).text()) === label)
    if (x.length !== 1 || !x.next().hasClass('inner-value'))
      throw Error('Missing or ambiguous ' + label)
    return x.next()
  }
  const text = (k) => clean(field(k).text())
  const year = clean(field('TAX YEAR').find('p span').first().text())
  if (
    !pinPattern.test(id) ||
    clean($('title').text()) !== 'PARCEL DETAILS FOR ' + id ||
    text('PARCEL NUMBER') !== id.replace(/^(..)(..)(...)(...)$/, '$1-$2-$3-$4') ||
    !/^20\d\d$/.test(year) ||
    !clean($('body').text()).includes('KANE COUNTY PROPERTY TAX INQUIRY')
  )
    throw invalidSourceRecord;
  const raw = field('SITE ADDRESS').text().trim()
  const m = /^([^\r\n]+)\r?\n\s*([^,\r\n]+),\s*([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/i.exec(raw)
  if (!m && (!prior || raw)) throw Error('Missing or ambiguous site address')
  const address = m ? siteAddress(...m.slice(1)) : null
  const legal =
    text('LEGAL DESCRIPTION (NOT FOR USE IN DEEDS OR OTHER TRANSACTIONAL DOCUMENTS)') || null
  const years = box
    .find('a[href^="/parcel/view/"]')
    .toArray()
    .map((a) => {
      const path = $(a).attr('href'),
        y = path.split('/').at(-1)
      if (
        !/^(19|20)\d\d$/.test(y) ||
        path !== '/parcel/view/' + id + '/' + y ||
        clean($(a).find('span').first().text()) !== 'TAX YEAR ' + y
      )
        throw invalidSourceRecord;
      return y
    })
  if (!years.includes(year) || new Set(years).size !== years.length)
    throw invalidSourceRecord;
  return { address, year, legal, years, text }
}

function context({ input, writeJson, writeRelationship }, id) {
  if (
    !pinPattern.test(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  const put = async (type, data, name = type, source = 'source_http_request') => {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, source)
    return name
  }
  async function source(c) {
    const key = c.name === 'parcel' ? 'source_http_request' : 'source_http_request_' + c.name
    await writeJson(key, c.request)
    await link('source_http_request_has_source_document', key, input.capture_documents[c.name])
    return key
  }
  async function property(address, legal, use) {
    const p = {
      parcel_identifier: id,
      property_legal_description_text: legal,
      property_type: 'LandParcel',
    }
    const usage = /^(RESIDENTIAL|INDUSTRIAL|COMMERCIAL|AGRICULTURAL)\b/.exec(use)?.[1]
    if (usage) p.property_usage_type = usage[0] + usage.slice(1).toLowerCase()
    if (/\bIMPROVED LOT\b/.test(use)) p.build_status = 'Improved'
    if (/^VACANT LOTS-LAND$/.test(use)) p.build_status = 'VacantLand'
    const lot = /^(?:(.+?) (?:- )?)?(?:LOT|LT) ([A-Z0-9-]+)$/.exec(legal || '')
    if (lot?.[1] && /\b(?:SUBDIVISION|SUB|NEIGHBORHOOD|UNIT)\b/.test(lot[1]))
      p.subdivision = lot[1].replace(/\s+:\s+/g, ' ')
    await put('property', p)
    await put('location', {
      section: null,
      township: null,
      range: null,
      block: /\b(?:BLK|BLOCK) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
      lot: lot?.[2] || null,
    })
    await put('normalized_address', address)
    await link('property_has_location', 'property', 'location')
    await link('property_has_address', 'property', 'normalized_address')
  }
  return { link, put, property, source }
}

import { load } from 'cheerio'
function amount(s) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s))
    throw Error('Invalid number in parcel report')
  return Number(s.replace(/[$,]/g, ''))
}
function rows($, key, header) {
  const table = $('#' + key + ' table')
  if (!table.length) return []
  if (
    table.length !== 1 ||
    table
      .find('thead th')
      .toArray()
      .map((t) => clean($(t).text()))
      .join('|') !== header
  )
    throw Error('Unexpected columns in ' + key)
  return table
    .find('tbody tr')
    .toArray()
    .map((tr) => {
      const cells = $(tr)
        .children('td,th')
        .toArray()
        .map((t) => clean($(t).text()))
      if (cells.length !== header.split('|').length) throw Error('Malformed row in ' + key)
      return { cells, tr: $(tr) }
    })
}
async function report(h) {
  const captures = h.input.captures.captures,
    c = captures[0]
  const id = c.request.url.slice(root.length).split('/')[0]
  const ctx = context(h, id)
  const $ = load(await h.readCapture('parcel')),
    info = overview($, id)
  if (
    c.name !== 'parcel' ||
    c.request.method !== 'GET' ||
    Object.keys(c.request.multiValueQueryString || {}).length ||
    ![root + id, root + id + '/' + info.year].includes(c.request.url) ||
    info.years.some((y) => y > info.year)
  )
    throw invalidSourceRecord;
  await ctx.source(c)
  await ctx.property(info.address, info.legal, info.text('PROPERTY CLASS').replace(/^\d+ - /, ''))
  return { ...ctx, $, info, captures, id }
}

function transactions($, info) {
  const sales = rows($, 'SalesHistoryCustom', 'YEAR|DOCUMENT #|SALE TYPE|SALE DATE|PRICE')
  if (!sales.length && !clean($('#SalesHistoryCustom').text()).includes('NO SALES HISTORY'))
    throw invalidSourceRecord;
  const docs = new Set()
  const records = sales
    .map(({ cells, tr }) => {
      const [year, doc, type, when, price] = cells
      const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(when)
      if (
        !match ||
        !/^\d{4}$/.test(year) ||
        !/^(?:\d{4}K\d+|NONE \(\d+\))$/.test(doc) ||
        docs.has(doc) ||
        tr.find('td').eq(1).find('a').attr('href')?.trim() !==
          'https://lrs.kanecountyrecorder.net/search?docNo=' + doc
      )
        throw invalidSourceRecord;
      docs.add(doc)
      // The document year can differ from the sale date.
      const date = match[3] + '-' + match[1].padStart(2, '0') + '-' + match[2].padStart(2, '0')
      if (date < '1800-01-01' || new Date(date).toISOString().slice(0, 10) !== date)
        throw invalidSourceRecord;
      const sale = { ownership_transfer_date: date }
      const multi = /\b(?:MULTI\w*|PARCELS|PINS|LOTS|LTS|BULK|PACKAGE)\b/.test(
        [type, info.legal, tr.text()].join(' ').toUpperCase(),
      )
      // Kane also reports portfolio consideration on individual PIN pages
      // under Other. With no allocation or instrument classification we
      // cannot assign these amounts to individual parcels.
      if (!multi && type !== 'OTHER' && price && amount(price) > 0)
        sale.purchase_price_amount = amount(price)
      return { sale, date, type, doc: doc.startsWith('NONE ') ? null : doc }
    })
    .sort((a, b) => b.date.localeCompare(a.date))
  return records
}
async function mapPreparedRecord(h) {
  const { link, put, $, info, captures, id } = await report(h)
  const records = transactions($, info)
  if (captures.length !== 1 || !records.length) throw invalidSourceRecord;
  for (const [i, { sale, date, type, doc }] of records.entries()) {
    const key = await put('sales_history', sale, 'sales_history_' + i)
    const file = await put(
      'file',
      {
        name: 'Kane PIN ' + id + ' ' + type + (doc ? ' ' + doc : '') + ' (' + date + ')',
        original_url: captures[0].request.url + '#SalesHistoryCustom',
      },
      'file_' + i,
    )
    await link('property_has_file', 'property', file)
    // The Sales History group has a single primary sale and sale-file edge.
    if (!i) {
      await link('property_has_sales_history', 'property', key)
      await link('sales_history_has_file', key, file)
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["year#"])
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
