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
    !/^(?:19|20)\d\d$/.test(year) ||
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
        !/^(?:19|20)\d\d$/.test(y) ||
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
function category(s) {
  if (/SCHOOL (DISTRICT|DIST)\b/.test(s)) return 'School District'
  if (/FIRE (DISTRICT|DIST)\b/.test(s)) return 'Fire District'
  if (/\bLIBRARY\b/.test(s)) return 'Library District'
  if (/ COUNTY$/.test(s)) return 'County'
  if (/ VILLAGE$|^CITY OF /.test(s)) return 'Municipal'
  if (/\bCOLLEGE \d+$/.test(s)) return 'Community College District'
  if (/\b(?:PARK DISTRICT|ROAD DIST|FOREST PRESERVE|AIRPORT AUTHORITY)$/.test(s))
    return 'Special District'
  return null
}
function annual($, info) {
  const { year, text } = info
  const assessment = rows(
    $,
    'Assessments',
    'LEVEL|HOMESITE|DWELLING|FARM LAND|FARM BUILDING|MINERAL|TOTAL|PARTIAL BUILDING',
  )
  const bill = rows(
    $,
    'Billing1',
    'INSTALLMENT|DATE DUE|TAX BILLED|PENALTY BILLED|COST BILLED|DRAINAGE BILLED|TOTAL BILLED|AMOUNT PAID|DATE PAID|TOTAL UNPAID',
  )
  const bodies = rows($, 'TaxBodies1', 'DISTRICT|TAX RATE|EXTENSION')
  const exemptions = rows($, 'ExemptionsKane', 'EXEMPTIONS APPROVED FOR THIS YEAR|GRANTED AMOUNT')
  const tax = {
    tax_year: +year,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  // The first assessment is the latest level reached for this year. Only
  // DOR Equalized is final. Never use the Prior Year Equalized comparison.
  // A legacy, unbilled roll can show all-zero levels above the only
  // populated township valuation. Preserve that preliminary valuation.
  const archive =
    !bill.length &&
    !bodies.length &&
    text('TOTAL TAX') === '$0.00' &&
    amount(text('TAX RATE')) === 0 &&
    amount(text('NET TAXABLE VALUE')) === 0 &&
    clean($('#Billing1').text()) === 'NO BILLING INFORMATION'
  const current = archive
    ? assessment.find(({ cells }) => cells[0] !== 'PRIOR YEAR EQUALIZED' && amount(cells[6]) > 0)
        ?.cells
    : assessment[0]?.cells
  if (!current || current[0] === 'PRIOR YEAR EQUALIZED') throw invalidSourceRecord;
  const [land, dwelling, farm, building, mineral, total] = current.slice(1, 7).map(amount)
  if (land + dwelling + farm + building + mineral !== total)
    throw Error('Conflicting assessment totals')
  tax.property_assessed_value_amount = total
  tax.property_land_amount = land + farm
  tax.property_building_amount = dwelling + building
  if (farm) tax.agricultural_valuation_amount = farm
  const relief = exemptions.map(({ cells: [label, value] }) => {
    const row = {
      tax_year: +year,
      exemption_type:
        {
          'OWNER OCCUPIED': 'Homestead',
          'SENIOR CITIZEN': 'Senior',
          'SENIOR ASSESSMENT FREEZE': 'Senior',
          'DISABLED PERSON': 'Wid/Vet/Dis',
        }[label] || null,
    }
    if (value !== '*') row.exemption_value = amount(value)
    return row
  })
  let billed = null
  if (archive) {
    if (relief.length && relief.every((x) => x.exemption_value != null))
      tax.property_exemption_amount = relief.reduce((a, x) => a + x.exemption_value, 0)
  } else if (text('TOTAL TAX') !== 'UNAVAILABLE') {
    if (
      !['DOR EQUALIZED', 'BOARD OF REVIEW EQUALIZED'].includes(current[0]) ||
      (!bodies.length && clean($('#TaxBodies1').text()) !== 'NO TAXING BODIES INFORMATION') ||
      bill.at(-1)?.cells[0] !== 'TOTAL'
    )
      throw invalidSourceRecord;
    const totals = bill.at(-1).cells
    const due = amount(text('TOTAL TAX')),
      rate = amount(text('TAX RATE')),
      taxable = amount(text('NET TAXABLE VALUE'))
    const sum = bill.slice(0, -1).reduce((n, b) => n + amount(b.cells[2]), 0)
    const footer = $('#TaxBodies1 tfoot td')
      .toArray()
      .map((td) => clean($(td).text()))
    // Total Tax includes separately itemized drainage, unlike the district
    // extensions. Late penalties and costs appear only in Total Billed.
    const base = amount(totals[2]),
      drainage = amount(totals[5])
    if (
      Math.abs(base + drainage - due) > 0.005 ||
      Math.abs(sum - base) > 0.005 ||
      (bodies.length && (amount(footer[1]) !== rate || amount(footer[2]) !== base))
    )
      throw invalidSourceRecord;
    billed = amount(totals[6])
    tax.yearly_tax_amount = due
    tax.millage_rate = Number((rate * 10).toFixed(7))
    tax.property_taxable_value_amount = taxable
    // Early bills without district detail may not itemize relief. Keep
    // the reported taxable value without assigning an unstated exemption.
    if (
      (relief.length || bodies.length || total === taxable) &&
      relief.every((x) => x.exemption_value != null)
    ) {
      const exempt = relief.reduce((a, x) => a + x.exemption_value, 0)
      if (total - exempt !== taxable) throw Error('Exemptions do not reconcile for ' + year)
      tax.property_exemption_amount = exempt
    }
    for (const row of relief) row.taxable_value_amount = taxable
  } else if (bill.length || text('TAX RATE') !== 'UNAVAILABLE')
    throw invalidSourceRecord;
  return { tax, relief, billed, authorities: bodies.map((b) => b.cells[0]) }
}
async function mapPreparedRecord(h) {
  const { link, put, $, info, captures, id, source } = await report(h)
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  for (const [i, { sale, type, doc }] of transactions($, info).entries()) {
    const key = await put('sales_history', sale, 'sales_history_' + i)
    await link('property_has_sales_history', 'property', key)
    if (!doc) continue
    const deed = { instrument_number: doc }
    const kind = {
      'TRUSTEE DEED': "Trustee's Deed",
      'WARRANTY DEED': 'Warranty Deed',
      'QUIT CLAIM DEED': 'Quitclaim Deed',
      'QUITCLAIM DEED': 'Quitclaim Deed',
      'SPECIAL WARRANTY DEED': 'Special Warranty Deed',
    }[type]
    if (kind) deed.deed_type = kind
    const d = await put('deed', deed, 'deed_' + i)
    await link('sales_history_has_deed', key, d)
  }
  const history = new Map()
  for (const {
    cells: [y, total, paid, unpaid],
    tr,
  } of rows($, 'PaymentHistory1', 'TAX YEAR|TOTAL BILLED|TOTAL PAID|AMOUNT UNPAID')) {
    if (
      history.has(y) ||
      !info.years.includes(y) ||
      tr.find('a').attr('href') !== '/parcel/view/' + id + '/' + y ||
      Math.abs(amount(total) - amount(paid) - amount(unpaid)) > 0.005
    )
      throw invalidSourceRecord;
    history.set(y, amount(total))
  }
  if (captures.length !== info.years.length) throw invalidSourceRecord;
  const names = new Map()
  const lot = (s) => /\b(?:LOT|LT) ([A-Z0-9-]+)$/.exec(s)?.[1]
  for (const year of info.years) {
    const main = year === info.year
    const c = captures.find((x) => x.name === (main ? 'parcel' : 'year' + year))
    if (
      !c ||
      (!main &&
        (c.request.method !== 'GET' ||
          c.request.url !== root + id + '/' + year ||
          Object.keys(c.request.multiValueQueryString || {}).length))
    )
      throw invalidSourceRecord;
    const page = main ? $ : load(await h.readCapture(c.name))
    const view = main ? info : overview(page, id, true)
    // The earliest roll may predate the assignment of a street address.
    // Require the same linked PIN and lot in that case. Never substitute mail.
    // Some menu entries are sale years with no actual tax report.
    if (
      !main &&
      !history.has(year) &&
      view.year === year &&
      clean(page('#Assessments').text()) === 'NO ASSESSMENT INFORMATION' &&
      clean(page('#Billing1').text()) === 'NO BILLING INFORMATION' &&
      !view.address &&
      !view.legal
    ) {
      await source(c)
      continue
    }
    if (
      view.year !== year ||
      (view.address
        ? JSON.stringify(view.address) !== JSON.stringify(info.address)
        : !lot(info.legal) || lot(info.legal) !== lot(view.legal) || info.address.unit_identifier)
    )
      throw invalidSourceRecord;
    const req = main ? 'source_http_request' : await source(c)
    const { tax, billed, relief, authorities } = annual(page, view)
    if ((history.get(year) ?? null) !== billed)
      throw invalidSourceRecord;
    const key = await put('tax', tax, 'tax_' + year, req)
    await link('property_has_tax', 'property', key)
    const file = await put(
      'file',
      { name: 'Kane County property tax inquiry ' + id + ' ' + year, original_url: c.request.url },
      'file_' + year,
      req,
    )
    await link('property_has_file', 'property', file)

    for (const [i, x] of relief.entries()) {
      await put('tax_exemption', x, 'tax_exemption_' + year + '_' + i, req)
    }
    for (const name of authorities) {
      if (!name) throw Error('Unnamed tax district')
      if (!names.has(name)) {
        const body = await put(
          'tax_jurisdiction',
          { jurisdiction_name: name, jurisdiction_type: category(name) },
          'tax_jurisdiction_' + names.size,
          req,
        )
        names.set(name, body)
      } else await link('tax_jurisdiction_has_source_http_request', names.get(name), req)
      await link('tax_has_tax_jurisdiction', key, names.get(name))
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
