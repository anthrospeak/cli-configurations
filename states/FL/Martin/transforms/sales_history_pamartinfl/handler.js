import { load } from 'cheerio'
const root = 'https://www.pamartinfl.gov/app/search/'
const pin = /^\d{2}-\d{2}-\d{2}-[A-Z0-9]{3}-[A-Z0-9]{3}-[A-Z0-9]{5}-\d$/
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcel(data, id) {
  const row = data.records?.[0]
  if (
    !pin.test(id) ||
    data.total !== 1 ||
    data.records?.length !== 1 ||
    row.PIN !== id ||
    row.PCNLink !== id.replace(/-/g, '') ||
    !Number.isSafeInteger(row.AIN) ||
    row.AIN < 1
  )
    throw invalidSourceRecord;
  return row
}
function checkCard($, row) {
  const headers = $('.building-table tr').filter(
    (_, tr) => $(tr).find('strong').first().text().trim() === 'PIN',
  )
  if (!headers.length) throw Error('Property card header missing')
  headers.each((_, tr) => {
    const cells = $(tr)
      .find('td')
      .toArray()
      .map((td) => clean($(td).clone().children('strong').remove().end().text()))
    if (
      cells[0] !== row.PIN ||
      cells[1] !== String(row.AIN) ||
      !cells[2] ||
      cells[2] !== clean(row.SitusAddress) ||
      cells[2] !== clean(row.FullSitusAddress)
    )
      throw invalidSourceRecord;
  })
  if (
    $('.parcel-map-frame').attr('data-pcn') !== row.PCNLink ||
    $('.parcel-map-frame').attr('data-ain') !== String(row.AIN)
  )
    throw invalidSourceRecord;
}
function address(street, city, postal, state = 'FL', site = true) {
  const line = clean(street).toUpperCase()
  city = clean(city).toUpperCase()
  const a =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+?) (ALY|AVE|BLVD|BND|BR|CIR|CRES|CSWY|CT|CTR|CV|DR|FRK|HOLW|HWY|ISLE|KNL|KNLS|LN|LOOP|MEWS|OVAL|PARK|PASS|PATH|PIKE|PKWY|PL|PLZ|PT|RD|RUN|SQ|ST|TER|TRCE|TRL|VLG|VW|WAY|XING)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |APT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  const z = postal && /^(\d{5})(?:-(\d{4}))?$/.exec(postal)
  if (
    !a ||
    !/[A-Z]/.test(a[3]) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    [a[3], city, a[6]].some(
      (v) =>
        v &&
        /^(?:X+|0+|NA|TBD|NONE|NULL|UNK|NO ADDRESS|NO NAME|PRIVATE)$|\b(?:CONFIDENTIAL|EXEMPT|VACANT|REDACTED|UNASSIGNED|UNKNOWN|UNNAMED|WITHHELD|NOT ASSIGNED|UNIT|APT|STE|SUITE)\b/.test(
          v,
        ),
    ) ||
    (postal && (!z || /^0+$/.test(z[1]) || (site && !/^3[234]/.test(z[1]))))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    county_name: site ? 'Martin' : undefined,
    street_number: a[1],
    street_pre_directional_text: a[2] || null,
    street_name: a[3],
    street_suffix_type: a[4][0] + a[4].slice(1).toLowerCase(),
    street_post_directional_text: a[5] || null,
    unit_identifier: a[6] || null,
    city_name: city,
    postal_code: z?.[1] || null,
    plus_four_postal_code: z?.[2] || null,
    route_number: null,
  }
}
function field($, scope, label) {
  const labels = $(scope)
    .find('strong')
    .filter((_, el) => clean($(el).text()) === label)
  if (labels.length !== 1) throw Error('Expected unique ' + label)
  return clean(labels.parent().clone().children('strong').remove().end().text())
}
function table($, selector, header) {
  const table = $(selector)
  const rows = table
    .find('tr')
    .toArray()
    .map((tr) =>
      $(tr)
        .children('td,th')
        .toArray()
        .map((td) => clean($(td).text())),
    )
  if (
    table.length !== 1 ||
    rows.shift()?.join('|') !== header ||
    rows.some((row) => row.length !== header.split('|').length)
  )
    throw invalidSourceRecord;
  return rows
}
function amount(s) {
  if (!/^\$ ?(?:\d{1,3}(?:,\d{3})*|\d+)(?:\.00)?$/.test(s)) throw Error('Invalid dollar field ' + s)
  return Number(s.replace(/[$ ,]/g, ''))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const query = captures.find((c) => c.name === 'parcel')?.request,
    card = captures.find((c) => c.name === 'card')?.request
  const q = query?.multiValueQueryString
  if (
    captures.length !== 2 ||
    query?.method !== 'GET' ||
    query.url !== root + 'real-property' ||
    Object.keys(q || {}).length !== 3 ||
    q.search?.length !== 1 ||
    String(q.format) !== 'json' ||
    String(q.searchField) !== 'parcelId'
  )
    throw invalidSourceRecord;
  const r = parcel(JSON.parse(await readCapture('parcel')), q.search[0])
  if (card?.method !== 'GET' || card.url !== root + 'view/' + r.AIN || card.multiValueQueryString)
    throw Error('Wrong card request')
  const $ = load(await readCapture('card'))
  checkCard($, r)
  const info = (label) => field($, '.general-info', label)
  const legal = clean(r.LegalDescription)
  if (
    info('Parcel ID') !== r.PIN ||
    info('Account Number') !== String(r.AIN) ||
    info('Property Address') !== clean(r.SitusAddress) ||
    info('Use Code/Property Class') !== clean(r.PropertyUseClass) ||
    !legal ||
    clean($('.full-legal-description td').clone().find('span').remove().end().text()) !== legal
  )
    throw invalidSourceRecord;
  const city = clean(r.SitusCity),
    suffix = ' ' + city + ' FL',
    site = clean(r.SitusAddress)
  if (!city || !site.endsWith(suffix)) throw invalidSourceRecord;
  // The card has no property postal code. Never use the owner mailing ZIP.
  let street = site.slice(0, -suffix.length)
  // These attached residences append the unit letter directly after the suffix.
  if (/Single Family - Attached|Condominium/i.test(r.PropertyUseClass))
    street = street.replace(/ ([A-DF-MO-RT-VX-Z])$/, ' UNIT $1')
  const addr = address(street, city, null)
  const unit = /\b(?:CONDO(?:MINIUM)? )?UNIT (?:NO\.? )?([A-Z0-9-]+)\b/i.exec(legal)
  if (
    (unit && unit[1] !== addr.unit_identifier) ||
    (/condominium/i.test(r.PropertyUseClass) && !addr.unit_identifier)
  )
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  for (const c of captures) {
    const name = 'source_http_request_' + c.name
    await writeJson(name, c.request)
    await link('source_http_request_has_source_document', name, input.capture_documents[c.name])
  }
  async function emit(type, value, name = type, sources = ['parcel', 'card']) {
    await writeJson(name, value)
    for (const s of sources) await link(type + '_has_source_http_request', name, 'source_http_request_' + s)
  }
  const buildings = $('.building-information').toArray()
  const prop = {
    parcel_identifier: r.PIN,
    property_legal_description_text: legal,
    property_type: addr.unit_identifier ? 'Unit' : buildings.length ? 'Building' : 'LandParcel',
  }
  if (clean(r.Subdivision) && !/^(?:N\/A|NONE|UNKNOWN)$/i.test(clean(r.Subdivision)))
    prop.subdivision = clean(r.Subdivision)
  if (/Single Family|Condominium|Residential|Duplex|Townhouse/i.test(r.PropertyUseClass))
    prop.property_usage_type = 'Residential'
  if (/Condominium/i.test(r.PropertyUseClass)) prop.ownership_estate_type = 'Condominium'
  const units = buildings.map((b) => field($, b, 'Number of Units'))
  if (units.length && units.every((n) => /^[1-9]\d*$/.test(n)))
    prop.number_of_units = units.reduce((s, x) => s + Number(x), 0)
  if (buildings.length) {
    const years = new Set(buildings.map((b) => field($, b, 'Year Built')))
    const year = Number([...years][0])
    if (years.size === 1 && Number.isInteger(year) && year > 1700 && year <= r.TaxYear)
      prop.property_structure_built_year = year
    prop.build_status = 'Improved'
  }
  await emit('property', prop)
  await emit('normalized_address', addr)
  await link('property_has_address', 'property', 'normalized_address')
  const latitude = Number(r.YCoordinates),
    longitude = Number(r.XCoordinates)
  const point = latitude || longitude
  if (
    point &&
    (!(latitude > 26 && latitude < 28 && longitude < -79 && longitude > -82) ||
      Number($('.parcel-map-frame').attr('data-x')) !== longitude ||
      Number($('.parcel-map-frame').attr('data-y')) !== latitude)
  )
    throw invalidSourceRecord;
  const location = { section: null, township: null, range: null, block: null }
  if (point) Object.assign(location, { latitude, longitude })
  for (const [k, regex] of [
    ['lot', /\bLOT (?:NO\.? )?([A-Z0-9]+)\b(?! ?(?:&|AND|THRU|-))/gi],
    ['block', /\b(?:BLK|BLOCK) ([A-Z0-9]+)\b/gi],
  ]) {
    const hits = [...legal.matchAll(regex)]
    if (hits.length === 1) location[k] = hits[0][1]
  }
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  const file = { name: 'Martin County property card ' + r.PIN, original_url: card.url }
  const transactions = table(
    $,
    '.sale-history-table table',
    'Sale Date|Sale Price|Grantor (Seller)|Deed Type|Doc Num|Book & Page',
  )
  const seen = new Set(),
    sales = []
  let previousDay
  for (const [day, price, seller, type, doc, bp] of transactions) {
    const amountPaid = amount(price)
    // The trailing 1/1/01 zero row without any recording or deed is a placeholder.
    if (
      day === '1/1/01' &&
      !amountPaid &&
      !type &&
      !doc &&
      !bp &&
      /^SELLER - see file for name$/i.test(seller)
    )
      continue
    const m = /^(\d\d?)\/(\d\d?)\/(\d\d)$/.exec(day)
    if (!m) throw Error('Missing sale date')
    const [book, page] = bp ? bp.split(' ') : []
    if ((bp && !/^\d+ \d+$/.test(bp)) || (!bp && !/^\d+$/.test(doc))) throw Error('Unclear deed reference')
    // The current sale in the JSON has a four-digit year. The descending card table
    // uses two digits. Resolve each prior sale within the rolling century ending there.
    let year = Number(clean(r.SaleDate).slice(0, 4))
    if (!Number.isInteger(year) || year < 1900 || year > r.TaxYear + 1) throw invalidSourceRecord;
    const tail = '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    year = 100 * Math.floor(year / 100) + Number(m[3])
    if (previousDay && year + tail > previousDay) year -= 100
    const date = year + tail
    if (
      year < 1900 ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw invalidSourceRecord;
    if (!sales.length) {
      const current = (k) => field($, '.current-sale', k)
      if (
        current('Sale Date') !== day ||
        amount(current('Sale Price')) !== amountPaid ||
        current('Deed Type') !== type ||
        current('Doc Num') !== doc ||
        current('Book & Page') !== bp
      )
        throw invalidSourceRecord;
    }
    if (
      !sales.length &&
      (date !== r.SaleDate.slice(0, 10) ||
        amountPaid !== r.SalePrice ||
        doc !== clean(r.InstrumentNum) ||
        (book || '') !== clean(r.Book) ||
        (page || '') !== clean(r.Page) ||
        type !== clean(r.DeedType))
    )
      throw invalidSourceRecord;
    if (previousDay && Number(previousDay.slice(0, 4)) - year > 80)
      throw invalidSourceRecord;
    previousDay = date
    const instrument = /^\d+$/.test(doc) ? doc : undefined
    for (const key of [bp && 'BP' + bp, instrument && 'I' + instrument].filter(Boolean)) {
      if (seen.has(key)) throw Error('Repeated recording')
      seen.add(key)
    }
    // Legacy alphabetical document markers cannot verify parcel-specific allocation.
    const aggregate =
      (doc && !instrument) ||
      /multi[ -]?(?:parcel|lot)|multiple (?:parcel|lot)|bulk sale|combined sale|more than one parcel/i.test(
        [type, seller, legal].join(' '),
      )
    sales.push({
      date,
      price: !aggregate && amountPaid > 0 ? amountPaid : undefined,
      type,
      instrument,
      book,
      page,
      seller,
      doc,
    })
  }
  if (!sales.length) throw noPublishedTransfer;
  file.name +=
    ' — ' +
    sales
      .map((s) =>
        [
          s.date,
          s.type,
          s.doc && 'Doc ' + s.doc,
          s.book && 'O ' + s.book + '/' + s.page,
          s.seller && !/^SELLER - see file/i.test(s.seller) && 'Grantor ' + s.seller,
        ]
          .filter(Boolean)
          .join(' '),
      )
      .join(' | ')
  await emit('file', file, 'file', ['card'])
  await link('property_has_file', 'property', 'file')
  for (const [i, s] of sales.entries()) {
    const name = 'sales_history_' + i
    await emit(
      'sales_history',
      { ownership_transfer_date: s.date, purchase_price_amount: s.price },
      name,
      i ? ['card'] : ['parcel', 'card'],
    )
    // Sales History permits a single primary link. Every prior transfer links directly to the card.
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
