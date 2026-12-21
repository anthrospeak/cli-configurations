import * as cheerio from 'cheerio'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function num(value) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value))
    throw Error('Invalid numeric field')
  return Number(value.replace(/,/g, ''))
}
function post(request) {
  if (
    request.url !== url ||
    request.method !== 'POST' ||
    request.multiValueQueryString ||
    !request.body
  )
    throw Error('Unexpected Cabarrus POST')
  const fields = {}
  for (const pair of request.body.split('&')) {
    const [key, raw] = pair.split('=').map(decodeURIComponent)
    if (Object.hasOwn(fields, key)) throw Error('Duplicate form field')
    fields[key] = raw
  }
  return fields
}
function checkId(input, id) {
  if (
    typeof id !== 'string' ||
    !/^\d{14}$/.test(id) ||
    /^0+$/.test(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
}
async function context(
  { input, readCapture, writeJson, writeRelationship },
  primary,
) {
  const captures = input.captures.captures
  const key = (name) => 'source_http_request_' + name
  let seq = 0
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const requests = {}
  for (const { name, request } of captures) {
    if (!input.capture_documents[name] || Object.hasOwn(requests, name))
      throw Error('Missing or duplicate capture')
    requests[name] = request
    await writeJson(key(name), request)
    await link(
      'source_http_request_has_source_document',
      key(name),
      input.capture_documents[name],
    )
  }
  async function put(type, data, name = type, source = primary) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }
  async function page(name) {
    const $ = cheerio.load(await readCapture(name))
    if (!/Cabarrus County, NC/.test(clean($('body').text())))
      throw invalidSourceRecord;
    return $
  }
  async function property(data, address, label) {
    await put('property', data)
    await put('normalized_address', address)
    await link('property_has_address', 'property', 'normalized_address')
    const legal = data.property_legal_description_text || ''
    await put('location', {
      lot: /\bLT ([\w-]+)/.exec(legal)?.[1] || null,
      block: /\bBLK ([\w-]+)/.exec(legal)?.[1] || null,
      township: null,
      section: null,
      range: null,
    })
    await link('property_has_location', 'property', 'location')
    await put('file', {
      name: 'Cabarrus County ' + label + ' ' + data.parcel_identifier,
      original_url: url,
    })
    await link('property_has_file', 'property', 'file')
  }
  return { requests, put, link, page, property, key }
}
function site(line) {
  const tokens = clean(line).toUpperCase().split(' ')
  if (
    /\b(?:UNKNOWN|UNASSIGNED|NONE|UNNAMED|NULL|NO ADDRESS|NO SITUS|NO NAME|NOT AVAILABLE|NOT ASSIGNED|UNAVAILABLE|TBD|TBA|VACANT|MULTIPLE|VARIOUS|NA|UNADDRESSED|PO BOX|P O BOX)\b/.test(
      tokens.join(' '),
    )
  )
    throw invalidSourceRecord;
  const number = tokens.shift()
  const dir = /^(N|S|E|W|NE|SW|NW|SE)$/
  const pre = dir.test(tokens[0]) ? tokens.shift() : null
  const suffixes =
    'Aly Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres Rdg Walk'.split(
      ' ',
    )
  const idx = tokens.findIndex(
    (t, i) => i > 0 && suffixes.some((v) => v.toUpperCase() === t),
  )
  const street = tokens.splice(0, Math.max(0, idx)).join(' ')
  const type = tokens.shift()
  const suffix = suffixes.find((v) => v.toUpperCase() === type)
  const post = dir.test(tokens[0]) ? tokens.shift() : null
  let unit = null
  if (/^(UNIT|APT|SUITE|STE|#)$/.test(tokens[0])) {
    tokens.shift()
    unit = tokens.shift() || ''
  } else if (tokens[0]?.startsWith('#')) unit = tokens.shift().slice(1)
  const city = tokens.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(street + ' ' + city) ||
    (pre && post) ||
    (unit != null && !/^[A-Z0-9-]+$/.test(unit)) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Cabarrus',
    city_name: city || null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit,
    route_number: null,
  }
}
const url = 'https://tax.cabarruscounty.us/RealEstate.aspx'
const prefix =
  'ctl00$contentplaceholderRealEstateSearch$usercontrolRealEstateSearch$'
const target =
  'ctl00$contentplaceholderRealEstateSearchResults$usercontrolRealEstateSearchResult$gridviewSearchResults'
function parcelRow($, id) {
  const grid = $('table[id$="_gridviewSearchResults"]')
  const cells = grid.find('tr').last().find('td')
  if (
    grid.length !== 1 ||
    grid.find('tr').length !== 2 ||
    cells.length !== 9 ||
    clean(cells.eq(0).text()) !== id ||
    clean(grid.find('th').eq(2).text()) !== 'Property Address'
  )
    throw invalidSourceRecord;
  const address = clean(cells.eq(2).text())
  site(address)
  return address
}
function grid($, key) {
  const table = $('table[id$="_gridview' + key + '"]')
  if (table.length > 1 || table.find('a[href*="Page$"]').length)
    throw Error('Ambiguous or paged ' + key)
  return table
    .find('tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .find('td,th')
        .toArray()
        .map((x) => clean($(x).text())),
    )
}
function sales($) {
  const [header, ...rows] = grid($, 'ParcelSalesData')
  if (!header) return []
  if (
    header.join('|') !==
    'Book|Page|Sale Date|Deed Type|Qualified/Unqualified|Sales Price|Vacant/Improved|Instrument Number'
  )
    throw invalidSourceRecord;
  const seen = new Set()
  return rows
    .map((row) => {
      const [book, page, raw, code, , amount, , instrument] = row
      const d = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(raw)
      const date = d && [d[3], d[1], d[2]].join('-')
      if (
        row.length !== 8 ||
        !date ||
        date <= '1900-01-01' ||
        !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date
      )
        throw invalidSourceRecord;
      const sale = { ownership_transfer_date: date }
      if (amount && num(amount) > 0) sale.purchase_price_amount = num(amount)
      const deed = {}
      if (book && page && Number(book) && Number(page)) {
        const key = book + '/' + page
        if (seen.has(key)) throw Error('Duplicate or conflicting deed')
        seen.add(key)
        deed.book = book
        deed.page = page
      }
      if (instrument && instrument !== code && /\d/.test(instrument))
        deed.instrument_number = instrument
      const type = {
        GW: 'Warranty Deed',
        WD: 'Warranty Deed',
        SW: 'Special Warranty Deed',
        QC: 'Quitclaim Deed',
      }[code]
      if (type) deed.deed_type = type
      return { sale, deed }
    })
    .sort((a, b) =>
      b.sale.ownership_transfer_date.localeCompare(
        a.sale.ownership_transfer_date,
      ),
    )
}
async function assessment(helpers) {
  const { input } = helpers
  const ctx = await context(helpers, 'assessment')
  const { requests, page, property, link, key } = ctx
  if (Object.keys(requests).length !== 2)
    throw Error('Expected results and assessment')
  const $ = await page('assessment'),
    list = await page('results')
  function summary(field) {
    const node = $(
      '[id$="_usercontrolRealEstateParcelSummaryInfo_' + field + '"]',
    )
    if (node.length !== 1) throw Error('Missing assessment field ' + field)
    return clean(node.text())
  }
  const id = summary('LabelParcelNumber')
  checkId(input, id)
  const year = $('select[id$="_dropdownlistTaxYear"] option[selected]').attr(
    'value',
  )
  if (!/^20\d\d$/.test(year)) throw invalidSourceRecord;
  for (const name of ['results', 'assessment']) {
    const fields = post(requests[name])
    if (
      ['Sheet', 'Block', 'Parcel', 'Interest']
        .map((k) => fields[prefix + 'ctrlParcelNumber$txt' + k])
        .join('') !== id ||
      fields[prefix + 'dropdownlistTaxYear'] !== year ||
      (name === 'results'
        ? fields[prefix + 'buttonSearch'] !== 'Search'
        : fields.__EVENTTARGET !== target ||
          fields.__EVENTARGUMENT !== 'Select$0')
    )
      throw invalidSourceRecord;
  }
  const address = parcelRow($, id)
  const row = grid($, 'SearchResults')[1]
  if (
    parcelRow(list, id) !== address ||
    JSON.stringify(grid(list, 'SearchResults')[1]) !== JSON.stringify(row) ||
    row[3] !== summary('labelAccountNumber') ||
    row[7] !== summary('labelLegalDescription') ||
    row[8] !== summary('lblAltParcelNumberValue')
  )
    throw invalidSourceRecord;
  const buildings = grid($, 'ParcelBuilding').slice(1)
  if (
    buildings.length !== num(row[1]) ||
    buildings.length > 1 ||
    buildings.some(
      (b) =>
        b.length !== 16 ||
        b[8] !== address ||
        num(b[6]) !== num(summary('labelBuilding')) ||
        num(b[3]) + num(b[4]) !== num(b[5]),
    )
  )
    throw invalidSourceRecord;
  const b = buildings[0]
  const land = grid($, 'ParcelMarketLandData')
    .slice(2)
    .filter((r) => r[0] !== 'Total Market')
  const use = grid($, 'ParcelBldgUseModel')[1]?.[0] || ''
  const townhouse = use.endsWith(' - SINGLE FAMILY TOWNHOUSE')
  const house = use.endsWith(' - SINGLE FAMILY RESIDENTIAL')
  const data = {
    parcel_identifier: id,
    property_legal_description_text: row[7] || null,
    property_type: b ? 'Building' : 'LandParcel',
  }
  if (land.length === 1 && land[0][2]) data.zoning = land[0][2]
  const subdivision = /^LT [\w-]+ (.+?)(?: MAP \d+)?$/.exec(row[7])
  if (subdivision) data.subdivision = subdivision[1]
  if (b) {
    if (/^\d{4}$/.test(b[1]) && num(b[1]) > 0)
      data.property_structure_built_year = num(b[1])
    if (/^\d{4}$/.test(b[2]) && num(b[2]) > 0)
      data.property_effective_built_year = num(b[2])
    data.build_status = 'Improved'
    if (house || townhouse) {
      data.property_usage_type = 'Residential'
      data.number_of_units = 1
    }
    if (townhouse) data.structure_form = 'TownhouseRowhouse'
  }
  await property(data, site(address), 'assessment ' + year)
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    key('results'),
  )
  return { ...ctx, $, summary, id, row, b, land, year: Number(year), townhouse }
}
async function mapPreparedRecord(helpers) {
  const { $, put, link } = await assessment(helpers)
  const transfers = sales($)
  if (!transfers.length) throw noPublishedTransfer;
  for (const [i, { sale }] of transfers.entries()) {
    const name = await put('sales_history', sale, 'sales_history_' + i)
    // Sales History permits only one property edge and one file edge.
    if (!i) {
      await link('property_has_sales_history', 'property', name)
      await link('sales_history_has_file', name, 'file')
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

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
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
