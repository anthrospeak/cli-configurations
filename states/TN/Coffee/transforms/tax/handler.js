import * as cheerio from 'cheerio'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|ALL|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pike Tpke Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  )
const suffix = (s) =>
  ({
    TURNPIKE: 'Tpke',
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s)
function address(number, pre, name, type, post, unit, city, zip, state) {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) \d+(?:-?[A-Z])?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number: /^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) (\d+(?:-?[A-Z])?)$/.exec(name)?.[1] ?? null,
  }
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)
  const separate = clean(a.unit)
  const unit = marker.exec(separate)?.[1] || separate
  if (inline && separate && inline[1] !== unit) throw invalidSourceRecord;
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw invalidSourceRecord;

  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const cardinal = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' }
  if (words.length > 2 && Object.hasOwn(cardinal, words[0])) words[0] = cardinal[words[0]]
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : ''
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : ''
  const type = suffix(words.at(-1)) ? words.pop() : ''
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Coffee',
  }
}

// Coffee County archive. Query the public Map search, including paid receipts.
const root = 'https://tennesseetrustee.org/'
const pin = /^((?!000)\d{3}[A-Z]?)([A-Z]?)((?!00000)\d{5})(000)$/
function form(id) {
  const [, map, group, parcel] = pin.exec(id)
  return (
    'search%5B6%5D=' +
    map +
    '&search%5B8%5D=' +
    group +
    '&search%5B9%5D=' +
    parcel.slice(0, 3) +
    '.' +
    parcel.slice(3) +
    '&search%5B11%5D='
  )
}
function table($, id) {
  const [, map, group, parcel] = pin.exec(id)
  if (!/COFFEE COUNTY/.test(clean($('body').text())) || !$('a[href*="entity=coffee"]').length)
    throw invalidSourceRecord;
  const table = $('[data-open-card]').first().closest('table')
  const labels = table
    .find('thead th')
    .toArray()
    .map((el) => clean($(el).text()))
  if (
    labels.slice(1, 8).join('|') !==
    'PROPERTY ADDRESS|RECEIPT NUMBER|RECEIPT YEAR|CONTROL MAP|GROUP|PARCEL|SL'
  )
    throw invalidSourceRecord;
  // The archive was last updated in June 2024. Reject later roll years.
  const rows = []
  for (const tr of table.find('tbody tr').toArray()) {
    const cells = $(tr)
      .children('td')
      .toArray()
      .map((x) => clean($(x).text()))
    const [, street, receipt, year, sheet, g, p, si] = cells
    if (
      cells.length < 8 ||
      !/^\d{1,3}\.\d\d$/.test(p) ||
      sheet !== map ||
      g !== group ||
      p.replace('.', '').padStart(5, '0') !== parcel ||
      (si && si !== '000')
    )
      throw invalidSourceRecord;
    const cards = $(tr).find('[data-open-card]'),
      key = cards.attr('data-open-card')
    if (
      cards.length !== 1 ||
      !/^\d+$/.test(key) ||
      !/^\d+$/.test(receipt) ||
      !/^(?:19\d{2}|20[01]\d|202[0-4])$/.test(year) ||
      rows.some((x) => x.key === key || x.year === year)
    )
      throw invalidSourceRecord;
    rows.push({ year, receipt, key, street, position: rows.length + 1 })
  }
  if (!rows.length || rows.length !== $('[data-open-card]').length)
    throw invalidSourceRecord;
  rows.sort((a, b) => b.year - a.year)
  // The newest receipt and its card must independently identify a numbered
  // situs. A historical receipt can print only that same street. Such a
  // receipt contributes a levy by year and number, never a house number.
  const site = taxSite(rows[0].street)
  rows[0].site = site
  const streetOnly = [site.street_pre_directional_text, site.street_name,
    site.street_suffix_type, site.street_post_directional_text].filter(Boolean).join(' ').toUpperCase()
  for (const older of rows.slice(1)) {
    if (!site.unit_identifier && !/\d/.test(older.street)) {
      const parts = older.street.split(' ')
      const type = suffix(parts.at(-1))
      if (type) parts[parts.length - 1] = type.toUpperCase()
      if (parts.join(' ') === streetOnly) continue
    }
    if (JSON.stringify(taxSite(older.street)) !== JSON.stringify(site))
      throw invalidSourceRecord
  }
  return rows
}
function taxSite(street) {
  // Early search rows print the house number last. The tax cards repeat the situs.
  const line = clean(street)
  const reversed = /^([A-Z].*) (\d+[A-Z]?)$/.exec(line)
  return siteOf({
    street: reversed ? reversed[2] + ' ' + reversed[1] : line,
    city: null,
    zip: null,
    state: 'TN',
  })
}
function field($, name) {
  const cell = $('td').filter((_, e) => clean($(e).text()) === name + ':')
  if (cell.length !== 1 || !cell.next('td').length) throw invalidSourceRecord
  return clean(cell.next('td').text())
}
function validateCard($, id, row) {
  if (
    !clean($.root().text()).includes('COFFEE COUNTY') ||
    field($, 'COUNTY #') !== '16' ||
    field($, 'PROPERTY ID').replaceAll(' ', '') !== id ||
    field($, 'RECEIPT YEAR') !== row.year ||
    field($, 'RECEIPT NUMBER') !== row.receipt
  )
    throw invalidSourceRecord;
  if (JSON.stringify(taxSite(field($, 'PROPERTY ADDRESS'))) !== JSON.stringify(row.site))
    throw invalidSourceRecord;
}
function dollars(text) {
  if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)\.\d\d$/.test(text)) throw invalidSourceRecord
  const value = Number(text.slice(1).replaceAll(',', ''))
  if (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER / 100) throw invalidSourceRecord
  return value
}
function history($, rows) {
  if (
    $('#taxHistoryTable').length !== 1 ||
    clean($('#taxHistoryTable thead').text()).replaceAll(' ', '') !==
      'TAXYEARRECEIPTTAXAMTTAXPAIDDATELASTPAID'
  )
    throw invalidSourceRecord
  const amounts = {}
  for (const tr of $('#taxHistoryTable tbody tr').toArray()) {
    const cols = $(tr)
      .children('td')
      .toArray()
      .map((el) => clean($(el).text()))
    const [y, num, amt] = cols
    if (
      cols.length !== 5 ||
      Object.hasOwn(amounts, y) ||
      !rows.some((r) => r.year === y && r.receipt === num)
    )
      throw invalidSourceRecord;
    amounts[y] = { levy: dollars(amt), position: Object.keys(amounts).length + 1 }
  }
  if (Object.keys(amounts).length !== rows.length) throw invalidSourceRecord;
  return amounts
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship, map }) {
  const [search, ...cards] = input.captures.captures
  const req = search?.request
  const m =
    /^search%5B6%5D=(\d{3}[A-Z]?)&search%5B8%5D=([A-Z]?)&search%5B9%5D=(\d{3})\.(\d\d)&search%5B11%5D=$/.exec(
      req?.body,
    )
  const id = m?.slice(1).join('') + '000'
  if (
    !pin.test(id) ||
    input.captures.request_identifier !== id ||
    Object.keys(req).length !== 4 ||
    Object.keys(req.headers || {}).length !== 1 ||
    req.body !== form(id) ||
    req.url !== root + 'search.php' ||
    input.captures.sourceUrl !== req.url ||
    req.method !== 'POST' ||
    req.headers?.['content-type'] !== 'application/x-www-form-urlencoded' ||
    search.name !== 'search' ||
    req.multiValueQueryString
  )
    throw invalidSourceRecord;
  const result = cheerio.load(await readCapture('search'))
  if (result('table#example').length !== 1) throw invalidSourceRecord
  const rows = table(result, id)
  if (cards.length !== 1) throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function source(c) {
    const request = 'request_' + c.name.replaceAll('-', '_')
    const doc = input.capture_documents?.[c.name]
    if (!doc) throw invalidSourceRecord
    await writeJson(request, c.request)
    await link('source_http_request_has_source_document', request, doc)
    return request
  }
  const searchReq = await source(search)
  const cite = (type, name, r) => link(type + '_has_source_http_request', name, r)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const row = rows[0]
  const card = cards[0],
    q = card.request?.multiValueQueryString
  if (
    card.name !== 'assessment' ||
    card.request?.url !== root + 'taxcard.php' ||
    card.request.method !== 'GET' ||
    Object.keys(card.request).length !== 3 ||
    !Array.isArray(q?.id) ||
    Object.keys(q || {}).length !== 1 ||
    q.id?.length !== 1 ||
    q.id[0] !== row.key
  )
    throw invalidSourceRecord;
  const $ = cheerio.load(await readCapture(card.name))
  validateCard($, id, row)
  // The history panel repeats the situs and property ID outside the card table.
  const page = $.html()
  const repeatedSite = /Property Address:\s*([^<]+)<br\s*\/?>/i.exec(page)?.[1]
  const repeatedId = /Property ID:\s*([^<]+)<\/div>/i.exec(page)?.[1]
  if (
    clean(repeatedId) !== field($, 'PROPERTY ID') ||
    JSON.stringify(taxSite(repeatedSite)) !== JSON.stringify(row.site)
  )
    throw invalidSourceRecord;
  const amounts = history($, rows)
  const land = dollars(field($, 'LAND')),
    building = dollars(field($, 'IMPROVEMENTS')),
    total = dollars(field($, 'TOTAL PROPERTY'))
  if (Math.round(land * 100) + Math.round(building * 100) !== Math.round(total * 100)) throw invalidSourceRecord
  const request = await source(card)
  const file = 'file'
  await writeJson(file, {
    name: 'Coffee County ' + row.year + ' assessment',
    original_url: root + 'taxcard.php?id=' + row.key,
  })
  await cite('file', file, request)
  // Keep the card's printed APN. The compact form is just the search key.
  property.parcel_identifier = field($, 'PROPERTY ID')
  const usage = {
    RESIDENTIAL: 'Residential',
    FARM: 'Agricultural',
    AGRICULTURAL: 'Agricultural',
    COMMERCIAL: 'Commercial',
    INDUSTRIAL: 'Industrial',
  }
  const type = field($, 'TYPE')
  if (Object.hasOwn(usage, type)) property.property_usage_type = usage[type]
  if (building > 0) property.build_status = 'Improved'
  await writeJson('property', property)
  await writeJson('location', {
    lot: null,
    block: null,
    section: null,
    township: null,
    range: null,
  })
  await link('property_has_location', 'property', 'location')
  await cite('location', 'location', request)
  await writeJson('normalized_address', row.site)
  await link('property_has_address', 'property', 'normalized_address')
  await writeJson('tax_authority', {
    authority_name: 'Coffee County',
    authority_account_identifier: null,
    authority_category: 'County',
  })
  await link('property_has_tax_authority', 'property', 'tax_authority')
  for (const type of ['property', 'normalized_address', 'tax_authority']) {
    await cite(type, type, searchReq)
    await cite(type, type, request)
  }
  await link('property_has_file', 'property', file)
  const assessment = {
    property_land_amount: land,
    property_building_amount: building,
    ...(type === 'RESIDENTIAL' ? { property_market_value_amount: total } : {}),
    property_assessed_value_amount: dollars(field($, 'ASSESSED VALUE')),
  }
  // Record the exact labelled card cells in the source ledger. Verify the
  // selectors against the parsed values before flushing any queued writes.
  function traceCard(label, entity, key) {
    const cell = $('td').filter((_, e) => clean($(e).text()) === label + ':')
    const table = cell.closest('table')
    if (cell.length !== 1 || !table.hasClass('cardInfo')) throw invalidSourceRecord
    const path = []
    for (let node = cell.next('td'); node.length && !node.is('body'); node = node.parent()) {
      path.unshift(node[0].name + ':nth-child(' + (node.index() + 1) + ')')
    }
    const selector = 'body > ' + path.join(' > ')
    if ($(selector).length !== 1 || clean(map('assessment', selector, { entity, field: key })) !== field($, label))
      throw invalidSourceRecord
  }
  traceCard('PROPERTY ID', 'property', 'parcel_identifier')
  if (property.property_usage_type) traceCard('TYPE', 'property', 'property_usage_type')
  if (building > 0) traceCard('IMPROVEMENTS', 'property', 'build_status')
  for (const key of ['street_number', 'street_pre_directional_text', 'street_name',
    'street_suffix_type', 'street_post_directional_text', 'unit_identifier', 'route_number']) {
    if (row.site[key]) traceCard('PROPERTY ADDRESS', 'normalized_address', key)
  }
  for (const [key, label] of [
    ['property_land_amount', 'LAND'],
    ['property_building_amount', 'IMPROVEMENTS'],
    ['property_market_value_amount', 'TOTAL PROPERTY'],
    ['property_assessed_value_amount', 'ASSESSED VALUE'],
  ]) {
    if (Object.hasOwn(assessment, key)) traceCard(label, 'tax_' + row.year, key)
  }
  // One county levy per matching receipt. Older rows do not report values.
  for (const [i, entry] of rows.entries()) {
    const name = 'tax_' + entry.year
    const yearCell = '#example tbody tr:nth-child(' + entry.position + ') td:nth-child(4)'
    const levyCell = '#taxHistoryTable tbody tr:nth-child(' + amounts[entry.year].position + ') td:nth-child(3)'
    if (clean(map('search', yearCell, { entity: name, field: 'tax_year' })) !== entry.year ||
        dollars(clean(map('assessment', levyCell, { entity: name, field: 'yearly_tax_amount' }))) !== amounts[entry.year].levy)
      throw invalidSourceRecord
    await writeJson(name, {
      tax_year: Number(entry.year),
      ...(i === 0 ? assessment : { property_building_amount: null }),
      yearly_tax_amount: amounts[entry.year].levy,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
    await cite('tax', name, request)
    await link('property_has_tax', 'property', name)
    // The schema permits one direct tax-to-authority edge.
    if (!i) await link('tax_has_authority', name, 'tax_authority')
    await link('tax_has_file', name, file)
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
  if (archive.captures.some(c => !input.capture_documents?.[c.name]))
    return context.block('EMBED_CAPTURES_REQUIRED')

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
