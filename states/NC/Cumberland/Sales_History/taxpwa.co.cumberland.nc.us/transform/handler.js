import { load } from 'cheerio'
const base = 'https://taxpwa.co.cumberland.nc.us/camapwa/'
const header = '#ctl00_PageHeader1_'
const content = '#ctl00_ContentPlaceHolder1_'
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const pin = /^\d{4}-\d{2}-\d{4}$/
function one($, selector) {
  const match = $(selector)
  if (match.length !== 1) throw Error('Missing or duplicate ' + selector)
  return match
}
function situs(line) {
  const m =
    /^([1-9]\d{0,6}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*) (ST|DR|RD|AVE|LN|CT|CIR|BLVD|PL|WAY|TRL|HWY|PKWY|TER|LOOP|RUN|PT|PATH)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |#)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /\b(UNKNOWN|UNK|UNASSIGNED|UNNAMED|VACANT|NONE|NULL|N A|NA|NO ADDRESS|NO SITUS|NO SITE|NO NAME|NO STREET|NOT ASSIGNED|NOT AVAILABLE|NOT PROVIDED|NOT APPLICABLE|UNAVAILABLE|UNDETERMINED|UNDEVELOPED|TAX PARCEL|UNADDRESSED|TEMPORARY|UNDESIGNATED|TO BE DETERMINED|VARIOUS|UNDEFINED|TBD|TBA|PENDING|MULTIPLE|ADDRESS|UNIT|APT|STE|SUITE|LOT|BLOCK)\b/.test(
      m[3],
    ) ||
    /^(?:[A-Z]|\d+) /.test(m[3]) ||
    /\b\d+\b/.test(m[3]) ||
    (m[6] && /^(?:0+|NA|UNKNOWN|NONE|NULL|TBD|UNASSIGNED|-+)$/.test(m[6]))
  )
    throw Error('Missing or ambiguous Cumberland location')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    route_number: null,
    city_name: null,
    county_name: 'Cumberland',
    state_code: 'NC',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function identify($, id, name, prior) {
  const field = (k) => clean(one($, header + k).text())
  const pk = one($, header + 'hdnParcelPk').attr('value')
  const site = field('LocationAddressLabelInfo')
  const legal = field('PropertyDescriptionLabelInfo')
  const year = field('TaxYear')
  const owner = field('DetailsView1')
  const reid = field('ReidLabelInfo')
  const titles = {
    parcel: 'PROPERTY SUMMARY',
    building: 'BUILDING SUMMARY',
    deeds: 'OWNERSHIP HISTORY',
    land: 'LAND SUMMARY',
  }
  if (
    !pin.test(id) ||
    field('PinLabelInfo') !== id ||
    !/^[1-9]\d*$/.test(pk) ||
    reid !== id.replace(/-/g, '') + '000' ||
    !/^20\d\d$/.test(year) ||
    field('PageTitleLabel') !== titles[name] ||
    !legal ||
    !site ||
    !owner ||
    (prior &&
      (prior.pk !== pk ||
        prior.year !== year ||
        prior.site !== site ||
        prior.legal !== legal ||
        prior.owner !== owner))
  )
    throw Error('Conflicting or incomplete parcel identity on ' + name)
  const address = situs(site)
  if (
    name === 'building' &&
    (clean(one($, content + 'DetailsView1').text()) !== site ||
      clean(one($, content + 'TotalBldgCard').text()) !== '1')
  )
    throw Error('Building card or address conflict')
  return { pk, site, legal, year, owner, address }
}
function paths($, pk) {
  const pages = { deeds: ['Deeds', 'DeedDetails.aspx?PARCELPK=' + pk] }
  for (const [name, [tab, path]] of Object.entries(pages)) {
    if (one($, header + tab + 'HyperLink').attr('href') !== path)
      throw Error('Unverified ' + name + ' link')
  }
  return Object.entries(pages).map(([name, [, path]]) => [name, path])
}
const value = ($, key) => clean(one($, content + key).text())
function number(text) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text))
    throw Error('Invalid numeric evidence: ' + text)
  return Number(text.replace(/[$,]/g, ''))
}
function grid($, n, count) {
  const rows = one($, content + 'GridView' + n)
    .find('tr')
    .toArray()
  if (!rows.length || $(rows.shift()).children('th').length !== count)
    throw Error('Unexpected table header')
  return rows.map((row) => {
    const cells = $(row).children('td').toArray()
    if (cells.length !== count || $(row).find('table').length)
      throw Error('Incomplete or paginated table')
    return cells.map((cell) => clean($(cell).text()))
  })
}
async function context({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const pages = {}
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const source = (name) => 'source_http_request_' + name
  const evidence = (type, name, page) => link(type + '_has_source_http_request', name, source(page))
  async function put(type, data, page = 'parcel', name = type) {
    await writeJson(name, data)
    await evidence(type, name, page)
    return name
  }
  const $ = load(await readCapture('parcel'))
  const id = clean(one($, header + 'PinLabelInfo').text())
  const info = identify($, id, 'parcel')
  const expected = [['parcel', 'PropertySummary.aspx?PIN=' + id.replace(/-/g, '')], ...paths($, info.pk)]
  if (
    caps.length !== expected.length ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw Error('Conflicting parcel captures')
  for (const [name, path] of expected) {
    const [url, query] = path.split('?')
    const req = caps.find((c) => c.name === name)?.request
    const parts = query.split('&')
    const params = req?.multiValueQueryString
    if (
      req?.method !== 'GET' ||
      req.url !== base + url ||
      !params ||
      Object.keys(params).length !== parts.length ||
      parts.some((pair) => {
        const [k, v] = pair.split('=')
        return !Array.isArray(params[k]) || params[k].length !== 1 || params[k][0] !== v
      })
    )
      throw Error('Unexpected parcel request ' + name)
    const doc = name === 'parcel' ? $ : load(await readCapture(name))
    identify(doc, id, name, info)
    pages[name] = doc
    await writeJson(source(name), req)
    await link('source_http_request_has_source_document', source(name), input.capture_documents[name])
    await put(
      'file',
      {
        name: 'Cumberland County ' + clean(one(doc, header + 'PageTitleLabel').text()) + ' ' + id,
        original_url: base + path,
      },
      name,
      'file_' + name,
    )
  }
  // The administrative City field identifies the municipality. The postal locality
  // in the owner's mailing block is not part of Location Address.
  const admin = (i) => value($, 'DetailsView5_Label' + i)
  const city = admin(3)
  if (city && !/^(NONE|COUNTY|UNINCORPORATED|N\/A|UNKNOWN)$/.test(city))
    info.address.municipality_name = city
  await put('normalized_address', info.address)

  const { legal } = info
  const block = /(?:^| )BL:([A-Z0-9-]+)/.exec(legal)?.[1] || null
  const lot = /(?:^| )LO:([A-Z0-9-]+)/.exec(legal)?.[1] || null
  if (lot || block) {
    await put('location', { lot, block, township: null, section: null, range: null })
  }
  const buildings = number(value($, 'DetailsView7_totalBldgsLbl'))
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal,
    property_type: buildings ? 'Building' : 'LandParcel',
  }
  if (/^R\d+-RES$/.test(admin(6))) property.property_usage_type = 'Residential'
  const subdivision = /^([^:]+) LO:/.exec(legal)?.[1]
  if (subdivision) property.subdivision = subdivision
  const units = number(value($, 'DetailsView7_Label100'))
  if (units > 0) property.number_of_units = units
  async function saveProperty() {
    await put('property', property)
    await link('property_has_address', 'property', 'normalized_address')
    if (lot || block) await link('property_has_location', 'property', 'location')
    for (const name of Object.keys(pages)) await link('property_has_file', 'property', 'file_' + name)
  }
  return { $, pages, admin, info, id, buildings, property, link, evidence, put, saveProperty }
}

function fullDate(raw) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(raw)
  if (!m) throw Error('No full deed date')
  const date = m[3] + '-' + m[1] + '-' + m[2]
  if (
    date <= '1900-01-01' ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw Error('Invalid deed date')
  return date
}
function history({ $, pages: { deeds }, info }) {
  const summary = (i) => value($, 'DetailsView6_Label' + i)
  const rows = grid(deeds, 1, 9)
  const kinds = {
    'WD-WARRANTY DEED': 'Warranty Deed',
    'TD-TRUSTEES DEED': "Trustee's Deed",
    'CD-CORRECTIVE DEED': 'Correction Deed',
    'DE-DEED': 'Miscellaneous',
    'QC-QUIT CLAIM DEED': 'Quitclaim Deed',
    'SW-SPECIAL WARRANTY DEED': 'Special Warranty Deed',
  }
  const seen = new Set()
  const records = rows.map(([position, names, type, pct, stamps, price, book, page, date], i) => {
    const key = book + '/' + page
    const owners = names.split('/').map(clean)
    if (
      position !== (i ? i + ' BACK' : 'CURRENT') ||
      seen.has(key) ||
      !/^\d+\/\d+$/.test(key) ||
      !Object.hasOwn(kinds, type) ||
      owners.some((v) => !v) ||
      (!i &&
        (date !== summary(1) ||
          book !== summary(2) ||
          page !== summary(3) ||
          number(stamps) !== number(summary(4)) ||
          owners.join(';') !== info.owner.replace(/; */g, ';')))
    )
      throw Error('Ownership history conflict or unsupported deed')
    seen.add(key)
    const amount = number(price)
    const correction = type === 'CD-CORRECTIVE DEED'
    if (correction && amount) throw Error('Ambiguous corrective instrument')
    return {
      owners,
      correction,
      deed: { book, page, deed_type: kinds[type] },
      sale: {
        ownership_transfer_date: fullDate(date),
        ...(amount ? { purchase_price_amount: amount } : {}),
      },
    }
  })
  if (!records.length) throw Error('No ownership records')
  for (let i = 1; i < records.length; i++)
    if (records[i].sale.ownership_transfer_date > records[i - 1].sale.ownership_transfer_date)
      throw Error('Out of order history')
  // Reconcile the latest package and land transfers without treating the
  // same dated sale in the summary and deed table as two different sales.
  for (const k of [5, 7]) {
    const date = summary(k),
      amount = summary(k + 1)
    if (!date && !amount) continue
    const iso = fullDate(date)
    const price = amount ? number(amount) : 0
    const matches = records.filter((r) => !r.correction && r.sale.ownership_transfer_date === iso)
    if (!matches.length) {
      records.push({
        sale: { ownership_transfer_date: iso, ...(price ? { purchase_price_amount: price } : {}) },
        owners: [],
      })
    } else if (price && !matches.some((r) => r.sale.purchase_price_amount === price)) {
      if (matches.length !== 1 || matches[0].sale.purchase_price_amount)
        throw Error('Conflicting sale prices')
      matches[0].sale.purchase_price_amount = price
      matches[0].summary = true
    }
  }
  return records
}

export async function handler(helpers) {
  const ctx = await context(helpers)
  const { put, link, evidence } = ctx
  const transfers = history(ctx)
    .filter((r) => !r.correction)
    .sort((a, b) =>
      a.sale.ownership_transfer_date < b.sale.ownership_transfer_date
        ? 1
        : a.sale.ownership_transfer_date > b.sale.ownership_transfer_date
          ? -1
          : 0,
    )
  if (!transfers.length) throw Error('No transfers')
  await ctx.saveProperty()
  for (const [i, t] of transfers.entries()) {
    const page = t.deed ? 'deeds' : 'parcel'
    const sale = await put('sales_history', t.sale, page, 'sales_history_' + i)
    if (t.summary) await evidence('sales_history', sale, 'parcel')
    // Both edges are singular in this group. The earlier records retain
    // their individual links to the captured ownership table.
    if (!i) {
      await link('property_has_sales_history', 'property', sale)
      await link('sales_history_has_file', sale, 'file_' + page)
    }
  }
}
