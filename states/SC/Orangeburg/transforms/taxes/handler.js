// Exact Treasurer map number. Neither a shortened APN nor a PIN is an exact search.
const validId = (id) => typeof id === 'string' && /^(?!0000)\d{14}$/.test(id)
// Property descriptions may include a numbered street, but no city or ZIP.
// Retain the printed quadrant even when the source omits the street suffix.
function siteAddress(raw) {
  const line = raw
    ?.trim()
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ([NS]) ([EW])$/, ' $1$2')
  if (
    !line ||
    /[\r\n]|\b(?:UNKNOWN|VACANT|NONE|UNASSIGNED|UNNAMED|NOT ASSIGNED|NO NAME|TBD|UNK|NULL|NA|N A|ADDRESS|AND|OR|VARIOUS|MULTIPLE|BOX|PO|P O|TRACT)\b/.test(
      line,
    )
  )
    return null
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line)
  if (unit && /^(?:0+|NONE|NA|UNKNOWN)$/.test(unit[1])) return null
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = words.shift()
  if (!/^[1-9]\d{0,6}[A-Z]?$/.test(street_number)) return null
  const dir = (w) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[w] ||
    (/^(N|S|E|W|NE|SE|NW|SW)$/.test(w) ? w : null)
  const post = dir(words.at(-1))
  if (post) words.pop()
  const pre = words.length > 2 ? dir(words[0]) : null
  if (pre) words.shift()
  const route = /^(?:HIGHWAY|HWY) (\d+[A-Z]?)$/.exec(words.join(' '))
  const suffix = {
    STREET: 'St',
    ST: 'St',
    DRIVE: 'Dr',
    DR: 'Dr',
    ROAD: 'Rd',
    RD: 'Rd',
    LANE: 'Ln',
    LN: 'Ln',
    COURT: 'Ct',
    CT: 'Ct',
    CIRCLE: 'Cir',
    CIR: 'Cir',
    AVENUE: 'Ave',
    AVE: 'Ave',
    BOULEVARD: 'Blvd',
    BLVD: 'Blvd',
    WAY: 'Way',
    PARKWAY: 'Pkwy',
    PKWY: 'Pkwy',
    PLACE: 'Pl',
    PL: 'Pl',
    TRAIL: 'Trl',
    TRL: 'Trl',
    TERRACE: 'Ter',
    TER: 'Ter',
    RUN: 'Run',
    LOOP: 'Loop',
    EXT: 'Ext',
    HIGHWAY: 'Hwy',
    HWY: 'Hwy',
  }
  const type = route ? null : suffix[words.at(-1)] || null
  if (type) words.pop()
  const street_name = route ? 'HIGHWAY ' + route[1] : words.join(' ')
  if (
    !route &&
    ((!type && !(post && post.length === 2 && words.every((w) => /^[A-Z]+$/.test(w)))) ||
      !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
      !/[A-Z]/.test(street_name) ||
      /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG|E|N|NE|NW|S|SE|SW|W)\b/.test(street_name) ||
      words.some((w, i) => suffix[w] && /^\d/.test(words[i + 1])))
  )
    return null
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Orangeburg',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: route?.[1] || null,
    unit_identifier: unit?.[1] || null,
  }
}

function writer(ctx) {
  let n = 0
  const link = (type, from, to) => ctx.writeRelationship({ type, from, to, name: 'rel_' + ++n })
  async function emit(type, value, source, key = type) {
    await ctx.writeJson(key, value)
    await link(type + '_has_source_http_request', key, source)
    return key
  }
  async function base(id, address, source) {
    await emit(
      'property',
      { parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null },
      source,
    )
    await link(
      'property_has_address',
      'property',
      await emit('normalized_address', address, source),
    )
    await link(
      'property_has_location',
      'property',
      await emit(
        'location',
        {
          latitude: null,
          longitude: null,
          block: null,
          lot: null,
          range: null,
          township: null,
          section: null,
        },
        source,
      ),
    )
  }
  return { link, emit, base }
}
function verifiedRequest(r, url, query) {
  const q = r?.multiValueQueryString
  return (
    r?.method === 'GET' &&
    r.url === url &&
    Object.keys(r).length === 3 &&
    q &&
    Object.keys(q).length === Object.keys(query).length &&
    Object.keys(query).every(
      (k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === query[k][0],
    )
  )
}
const url = 'https://orangeburgtreasurer.qpaybill.com/Taxes/TaxesDetailsType4.aspx'
const prefix = 'ctl00_MainContent_lbl'
class InvalidBill extends Error {}
function bill(ctx, c, id, count) {
  const q = c?.request?.multiValueQueryString
  const receipt = q?.receiptNo?.[0],
    record = q?.recID?.[0]
  if (
    [receipt, record].some((x) => typeof x !== 'string' || !/^\d+$/.test(x)) ||
    c.name !== 'bill-' + count + '-' + receipt ||
    !verifiedRequest(c.request, url, { receiptNo: [receipt], recID: [record] })
  )
    throw new InvalidBill()
  const html = ctx.readCaptureBytes(c.name).toString()
  const query = '?receiptNo=' + receipt + '&recID=' + record
  if (!html.includes('action="./TaxesDetailsType4.aspx' + query.replace('&', '&amp;') + '"'))
    throw new InvalidBill()
  if (!html.includes('<span id="ctl00_lblCustomerName">Orangeburg County</span>'))
    throw new InvalidBill()
  const values = new Map()
  for (const [, key, text] of html.matchAll(
    /<span id="ctl00_MainContent_lbl(\w+)"[^>]*>([^<]*)<\/span>/g,
  )) {
    if (values.has(key)) throw new InvalidBill()
    if (
      /^(?:MapNo|RecordType|ReceiptAccount|ReceiptNo|ReceiptTaxYear|TaxYr|District|City|Assmt|MarketVal|Land\d+|Building\d+|LocalOpts|Fees|Cost|Penalty|Residential|Homestead|Other|CityTax|CountyTax|TotalTaxes|Desc2?|PropAddress|ReceiptDesc)$/.test(
        key,
      )
    )
      values.set(key, text.trim())
  }
  const field = (k) => values.get(k) || ''
  const year = field('TaxYr')
  const normalize = (text) => text.trim().replace(/\s+/g, ' ')
  if (
    field('ReceiptDesc') &&
    normalize(field('ReceiptDesc')) !== normalize(field('Desc') + ' ' + field('Desc2'))
  )
    throw new InvalidBill()
  if (
    !/^20\d\d$/.test(year) ||
    field('MapNo') !== id ||
    field('ReceiptNo') !== receipt ||
    field('RecordType') !== 'Real Estate' ||
    (field('ReceiptAccount') && field('ReceiptAccount') !== receipt) ||
    (field('ReceiptTaxYear') && field('ReceiptTaxYear') !== year)
  )
    throw new InvalidBill()
  // Older bills can put the lot in Desc, the street in Desc2 and a
  // subdivision in PropAddress. Never take an unnumbered subdivision as a site.
  const sites = []
  for (const k of ['PropAddress', 'Desc', 'Desc2']) {
    const raw = field(k)
    if (
      /\b(?:APT|UNIT|SUITE|STE|P\.? *O\.? BOX)\b|#/i.test(raw) &&
      !/^\d+[A-Z]?\s+[A-Z]/i.test(raw)
    )
      throw new InvalidBill()
    if (!/^\d+[A-Z]?\s+[A-Z]/i.test(raw)) continue
    const parts = raw.split(/\s{3,}/)
    if (parts.slice(1).some((p) => /\d|\b(?:UNIT|LOT|APT|SUITE|STE)\b|#/i.test(p)))
      throw new InvalidBill()
    const parsed = siteAddress(parts[0])
    if (!parsed) throw new InvalidBill()
    sites.push({ key: k, address: parsed })
  }
  const address = sites[0]?.address
  if (sites.some((x) => JSON.stringify(x.address) !== JSON.stringify(address)))
    throw new InvalidBill()
  const amount = (k) => {
    const value = field(k)
    if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(value)) throw new InvalidBill()
    const n = Number(value.replace(/[$,]/g, ''))
    if (!Number.isSafeInteger(Math.round(n * 100))) throw new InvalidBill()
    return n
  }
  const sum = (keys) => keys.reduce((s, k) => s + amount(k), 0)
  const components = (type) =>
    [...values.keys()].filter((k) => new RegExp('^' + type + '[0-9]+$').test(k) && field(k))
  const landKeys = components('Land'),
    buildingKeys = components('Building')
  const land = landKeys.length ? sum(landKeys) : null,
    building = buildingKeys.length ? sum(buildingKeys) : null
  const market = amount('MarketVal')
  if ((land === null) !== (building === null) || (land !== null && land + building !== market))
    throw new InvalidBill()
  const levy = (k) => {
    const parts = field(k).split('/')
    if (parts.length !== 2 || !/^\d+(?:\.\d*)?$/.test(parts[1].trim())) throw new InvalidBill()
    return Number(parts[1])
  }
  const city = field('City').split('/')[1]?.trim()
  if (!city && amount('CityTax') !== 0) throw new InvalidBill()
  const rate = levy('District') + (city ? levy('City') : 0)
  // Reconcile billed tax plus fees, excluding collection costs and penalties.
  const adjustments = ['Penalty', 'Cost'].filter((k) => field(k))
  const net = amount('TotalTaxes') - sum(adjustments)
  const charges =
    sum(['CountyTax', 'CityTax', 'Fees']) - sum(['Residential', 'Homestead', 'Other', 'LocalOpts'])
  if (Math.abs(charges - net) > 0.005 || net < 0) throw new InvalidBill()
  const tax = {
    tax_year: Number(year),
    property_land_amount: land,
    property_building_amount: building,
    property_market_value_amount: market,
    property_assessed_value_amount: amount('Assmt'),
    yearly_tax_amount: Math.round(net * 100) / 100,
    millage_rate: Math.round(rate * 10000) / 10000,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
  const refs = {
    tax_year: ['TaxYr'],
    property_land_amount: landKeys,
    property_building_amount: buildingKeys,
    property_market_value_amount: ['MarketVal'],
    property_assessed_value_amount: ['Assmt'],
    yearly_tax_amount: ['TotalTaxes', ...adjustments],
    millage_rate: city ? ['District', 'City'] : ['District'],
  }
  return {
    c,
    receipt,
    record,
    year,
    address,
    sites,
    tax,
    refs,
    homestead: amount('Homestead'),
    original_url: url + query,
  }
}
export async function handler(ctx) {
  const { captures, capture_documents: docs, parcel: seed } = ctx.input
  const id = captures?.request_identifier
  const items = captures?.captures
  if (
    !validId(id) ||
    (seed && seed.parcel_identifier !== id) ||
    !Array.isArray(items) ||
    !items.length
  )
    return ctx.reject('MISSING_PARCEL_BILLS')
  if (items.some((c) => !docs?.[c?.name])) return ctx.block('EMBED_CAPTURES_REQUIRED')
  let rows
  try {
    rows = items.map((c) => bill(ctx, c, id, items.length))
  } catch (e) {
    if (e instanceof InvalidBill) return ctx.reject('INVALID_TAX_BILL')
    throw e
  }
  if (!rows.some((r) => r.original_url === captures.sourceUrl))
    return ctx.reject('INVALID_TAX_SOURCE_URL')
  for (const k of ['year', 'receipt', 'record'])
    if (new Set(rows.map((row) => row[k])).size !== rows.length) return ctx.reject('DUPLICATE_BILL')
  rows.sort((a, b) => b.tax.tax_year - a.tax.tax_year)
  const site = rows.find((r) => r.address)
  if (
    !site ||
    rows.some((r) => r.address && JSON.stringify(r.address) !== JSON.stringify(site.address))
  )
    return ctx.reject('MISSING_OR_CONFLICTING_SITUS')
  const { base, link, emit } = writer(ctx)
  for (const row of rows) {
    const { c, year, tax, refs, original_url, receipt, homestead, address } = row
    const source = 'source_http_request_' + year
    const trace = (k, entity, field) => ctx.map(c.name, '#' + prefix + k, { entity, field })
    await ctx.writeJson(source, c.request)
    await link('source_http_request_has_source_document', source, docs[c.name])
    if (row === rows[0]) {
      await base(id, site.address, 'source_http_request_' + site.year)
      await link(
        'property_has_tax_authority',
        'property',
        await emit(
          'tax_authority',
          {
            authority_name: 'Orangeburg County',
            authority_category: 'County',
            authority_account_identifier: null,
          },
          source,
        ),
      )
    }
    trace('MapNo', 'property', 'parcel_identifier')
    if (address)
      for (const [k, v] of Object.entries(address))
        if (v && !['country_code', 'state_code', 'county_name'].includes(k))
          for (const siteField of row.sites) trace(siteField.key, 'normalized_address', k)
    if (row !== site) {
      await link('property_has_source_http_request', 'property', source)
      if (address)
        await link('normalized_address_has_source_http_request', 'normalized_address', source)
    }
    const key = await emit('tax', tax, source, 'tax_' + year)
    for (const [field, keys] of Object.entries(refs)) for (const k of keys) trace(k, key, field)
    await link('property_has_tax', 'property', key)
    // The Tax schema permits a single authority edge and a single exemption edge per group.
    if (row === rows[0]) await link('tax_has_authority', key, 'tax_authority')
    const file = await emit(
      'file',
      { name: 'Orangeburg County real estate tax notice ' + receipt, original_url },
      source,
      'file_' + year,
    )
    await link('property_has_file', 'property', file)
    await link('tax_has_file', key, file)
    if (homestead > 0) {
      const exemption = await emit(
        'tax_exemption',
        { tax_year: tax.tax_year, exemption_type: 'Homestead', exemption_value: homestead },
        source,
        'tax_exemption_' + year,
      )
      trace('TaxYr', exemption, 'tax_year')
      trace('Homestead', exemption, 'exemption_value')
      if (row === rows.find((r) => r.homestead > 0))
        await link('tax_has_exemptions', key, exemption)
    }
  }
}
