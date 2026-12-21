import * as cheerio from 'cheerio'
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const parcelPattern = /^(?:\d{6}-\d|\d{4}-\d{3})-\d{3}-\d{4}$/
function validId(id) {
  if (typeof id !== 'string' || !parcelPattern.test(id) || !/[1-9]/.test(id))
    throw invalidSourceRecord;
  return id
}
function site(street, city, zip, sub) {
  const line = clean(street).toUpperCase(),
    town = clean(city).toUpperCase(),
    postal = clean(zip)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '.-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PLZ|PATH|PASS|PT|SQ|ALY|VW|CV|WALK|RDG|HL)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE |SPC )([A-Z0-9-]+))?$/.exec(
      line,
    )
  const other = clean(sub)
    .toUpperCase()
    .replace(/^(?:# ?|UNIT |APT |STE |SUITE |SPC )/, '')
  const unit = m?.[6] || other
  if (
    !m ||
    /^9{4,}$/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|APT|UNIT|SUITE|STE|SPC|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(?:UNKNOWN|NONE|NULL|NA|N A|UNK|TBD|UNASSIGNED|UNAVAILABLE|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNNAMED|UNNUMBERED|NO NAME|MULTIPLE|VACANT|WITHHELD|REDACTED|INVALID|XXX+|PENDING)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    (other && other !== unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (town && !/^[A-Z][A-Z '.-]*$/.test(town)) ||
    (postal && !/^98\d{3}(?:-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Kitsap',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
    route_number: null,
  }
}
const pages = { saleshistory: 'Sales History', landlocation: 'Land & Location' }
const base = 'https://psearch.kitsap.gov/pdetails/Details'
function pageRecord($, page, id, previous) {
  validId(id)
  const header = $('main .panel-primary'),
    label = clean(header.find('.panel-heading h3').text())
  const parcel = clean(header.find('.panel-body > h4').text())
  const account = clean(header.find('.panel-body > p.hidden').text())
  const address = header.find('address small')
  if (
    header.length !== 1 ||
    label !== pages[page] ||
    parcel !== 'Parcel #: ' + id ||
    !/^\d+$/.test(account) ||
    address.length !== 1 ||
    $('main address').length !== 1 ||
    address.find('br').length !== 1
  )
    throw invalidSourceRecord;
  const [line, place] = address
    .html()
    .split(/<br\s*\/?>/i)
    .map(clean)
  const region = /^([A-Z .'-]+), WA (98\d{3}(?:-\d{4})?)$/.exec(place)
  if (!region) throw Error('Missing situs city, state or ZIP')
  const record = { id, account, address: site(line, region[1], region[2]) }
  if (previous && JSON.stringify(previous) !== JSON.stringify(record))
    throw invalidSourceRecord;
  return record
}
function cells($, tr) {
  return $(tr)
    .children('td,th')
    .toArray()
    .map((td) => clean($(td).text()))
}
function number(raw) {
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw))
    throw Error('Invalid numeric field ' + raw)
  const n = Number(raw.replace(/[$,]/g, ''))
  if (!Number.isFinite(n) || n > Number.MAX_SAFE_INTEGER)
    throw Error('Invalid amount')
  return n
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const sources = Object.keys(pages),
    docs = {},
    captures = input.captures.captures
  if (captures.length !== sources.length)
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, data, key = type, refs = sources) {
    await writeJson(key, data)
    for (const name of refs)
      await link(
        type + '_has_source_http_request',
        key,
        'source_http_request_' + name,
      )
  }
  async function attach(type, data, key = type, refs = sources) {
    await emit(type, data, key, refs)
    await link('property_has_' + type, 'property', key)
  }
  let record
  for (const page of sources) {
    const req = captures.find((c) => c.name === page)?.request,
      q = req?.multiValueQueryString
    if (
      req?.url !== base ||
      req.method !== 'GET' ||
      Object.keys(q || {})
        .sort()
        .join() !== 'page,parcel' ||
      !Array.isArray(q.parcel) ||
      q.parcel.length !== 1 ||
      JSON.stringify(q.page) !== JSON.stringify([page])
    )
      throw invalidSourceRecord;
    const $ = (docs[page] = cheerio.load(await readCapture(page)))
    record = pageRecord($, page, q.parcel[0], record)
    const key = 'source_http_request_' + page
    await writeJson(key, req)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[page],
    )
  }
  const { id, address } = record
  if (
    input.captures.sourceUrl !==
    base + '?parcel=' + id + '&page=landlocation'
  )
    throw invalidSourceRecord;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const land = docs.landlocation
  function fields($, rows) {
    const result = Object.create(null)
    for (const tr of rows.toArray()) {
      const pair = cells($, tr)
      if (pair.length !== 2 || !pair[0] || pair[0] in result)
        throw Error('Ambiguous parcel field ' + pair[0])
      result[pair[0]] = pair[1]
    }
    return result
  }
  const info = fields(
    land,
    land('main table tr').filter(
      (_, tr) =>
        land(tr).children('td').length === 2 &&
        land(tr).find('td:first-child strong').length > 0,
    ),
  )
  const plss = /^SEC (\d+), TWP (\d+), RNG (\d+[EW])\b/.exec(
    info['Sec-Twn-Rng-Qtr'],
  )
  const coords = /^(\d+\.\d+), (-\d+\.\d+)$/.exec(info['Latitude, Longitude'])
  if (
    !plss ||
    !coords ||
    !(
      +coords[1] > 47 &&
      +coords[1] < 48 &&
      +coords[2] > -123.5 &&
      +coords[2] < -122
    )
  )
    throw Error('Missing or conflicting land location')
  const location = {
    section: plss[1],
    township: plss[2],
    range: plss[3],
    latitude: +coords[1],
    longitude: +coords[2],
    lot: info.Lot || null,
    block: info.Block || null,
  }
  if (info.Zoning && !/^(?:N\/A|UNKNOWN|NONE)$/i.test(info.Zoning))
    property.zoning = info.Zoning
  if (/^(?:111|119) - /.test(info['Property Use']))
    property.property_usage_type = 'Residential'
  await emit('property', property)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  for (const name of sources)
    await attach(
      'file',
      {
        name: 'Kitsap County ' + pages[name] + ' ' + id,
        original_url: base + '?parcel=' + id + '&page=' + name,
      },
      'file_' + name,
      [name],
    )
  // Preserve published land references without requesting external pages.
  for (const [i, a] of land('main a.btn-primary[href]').toArray().entries()) {
    const href = land(a).attr('href'),
      label = clean(land(a).text())
    const plat = href.startsWith('https://psearch.kitsap.gov/PlatsSearch/')
    if (
      plat &&
      href !==
        'https://psearch.kitsap.gov/PlatsSearch/?SearchString=' +
          id.split('-')[0]
    )
      throw invalidSourceRecord;
    if (
      plat ||
      /^https:\/\/www\.kitsap\.gov\/dcd\/Pages\/[A-Za-z0-9_%.-]+\.aspx$/i.test(
        href,
      )
    )
      await attach(
        'file',
        { name: label, original_url: href },
        'file_land_' + i,
        ['landlocation'],
      )
  }
  await attach('location', location, 'location', ['landlocation'])
  const $ = docs.saleshistory,
    table = $('main table')
  const rows = table.children('tbody').toArray()
  if (
    table.length !== 1 ||
    !rows.length ||
    rows.length !== table.children('thead').length
  )
    throw invalidSourceRecord;
  const seen = new Set()
  let latest
  for (const [i, body] of rows.entries()) {
    const tr = $(body).children('tr'),
      row = cells($, tr.first())
    const [day, amount, excise, instrument] = row
    if (
      cells($, $(body).prev('thead').find('tr')).join('|') !==
        'Sale Date|Price|Excise No.|Instrument' ||
      row.length !== 4 ||
      ![1, 3].includes(tr.length)
    )
      throw invalidSourceRecord;
    const related = tr.length === 3
    if (
      related &&
      (clean(tr.eq(1).text()) !== 'Related Accounts' ||
        !tr
          .eq(2)
          .find('a')
          .toArray()
          .some((a) => clean($(a).text()) === id))
    )
      throw invalidSourceRecord;
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(day)
    if (!match || match[3] < '1901') throw Error('Missing transfer date')
    const date =
      match[3] +
      '-' +
      match[1].padStart(2, '0') +
      '-' +
      match[2].padStart(2, '0')
    if (
      new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date ||
      (latest && date > latest)
    )
      throw invalidSourceRecord;
    latest = date
    const anchors = tr.first().find('a').toArray()
    const label = anchors.length ? clean($(anchors[0]).text()) : excise
    const no = label.replace(/\s/g, '')
    if (no && seen.has(no)) throw Error('Duplicate excise reference')
    const urls = new Set()
    for (const a of anchors) {
      const href = $(a).attr('href')
      const scan =
        /^https:\/\/psearch\.kitsap\.gov\/pdetails\/Reet\/(\d{4})\/\d+[.]png$/.exec(
          href,
        )
      if (
        clean($(a).text()) !== label ||
        !/^\d{4}EX\d+$/.test(no) ||
        urls.has(href) ||
        (scan
          ? scan[1] !== no.slice(0, 4)
          : href !==
            'https://edis.kitsap.gov/excise2world/search.aspx?Excise+Number=' +
              no)
      )
        throw Error('Conflicting excise reference')
      urls.add(href)
    }
    if (no) seen.add(no)
    const sale = { ownership_transfer_date: date }
    if (
      amount &&
      !related &&
      !/multi|assemblage|bulk|related accounts/i.test(row.join(' '))
    )
      sale.purchase_price_amount = number(amount)
    const key = 'sales_history_' + (i + 1)
    await emit('sales_history', sale, key, ['saleshistory'])
    // The schema allows a single primary transfer and file edge.
    if (i === 0) {
      await link('property_has_sales_history', 'property', key)
      await link('sales_history_has_file', key, 'file_saleshistory')
    }
    if (no && !urls.size)
      urls.add(base + '?parcel=' + id + '&page=saleshistory')
    for (const [j, url] of [...urls].entries())
      await attach(
        'file',
        {
          name: 'Excise ' + label + (instrument ? ' · ' + instrument : ''),
          original_url: url,
        },
        'file_excise_' + (i + 1) + '_' + (j + 1),
        ['saleshistory'],
      )
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('s')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
