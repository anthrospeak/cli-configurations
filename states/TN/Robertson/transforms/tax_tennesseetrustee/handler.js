import * as cheerio from 'cheerio'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pike Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  )
const suffix = (s) =>
  ({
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
function address(number, pre, name, type, post, unit, city, zip, state = 'TN') {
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
    county_name: 'Robertson',
  }
}

// Robertson County Trustee archive. Query the public Map search, including paid receipts.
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
  if (!/ROBERTSON COUNTY/.test(clean($('body').text())) || !$('a[href*="entity=robertson"]').length)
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
  const rows = []
  for (const tr of table.find('tbody tr').toArray()) {
    const cells = $(tr)
      .children('td')
      .toArray()
      .map((x) => clean($(x).text()))
    const [, street, receipt, year, sheet, g, p, si] = cells
    if (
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
      !/^20\d\d$/.test(year) ||
      rows.some((x) => x.key === key || x.year === year)
    )
      throw invalidSourceRecord;
    const site = taxSite(street)
    if (rows.length && JSON.stringify(rows[0].site) !== JSON.stringify(site))
      throw invalidSourceRecord;
    rows.push({ year, receipt, key, site })
  }
  if (!rows.length || rows.length !== $('[data-open-card]').length)
    throw invalidSourceRecord;
  return rows.sort((a, b) => b.year - a.year)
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
  if (cell.length !== 1 || !cell.next('td').length) throw Error('Missing or repeated ' + name)
  return clean(cell.next('td').text())
}
function validateCard($, id, row) {
  if (
    !clean($.root().text()).includes('ROBERTSON COUNTY') ||
    field($, 'COUNTY #') !== '74' ||
    field($, 'PROPERTY ID').replaceAll(' ', '') !== id ||
    field($, 'RECEIPT YEAR') !== row.year ||
    field($, 'RECEIPT NUMBER') !== row.receipt
  )
    throw invalidSourceRecord;
  if (JSON.stringify(taxSite(field($, 'PROPERTY ADDRESS'))) !== JSON.stringify(row.site))
    throw invalidSourceRecord;
}
function dollars(text) {
  if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)\.\d\d$/.test(text)) throw Error('Invalid tax dollars ' + text)
  return Number(text.slice(1).replaceAll(',', ''))
}
function history($, rows) {
  if (
    $('#taxHistoryTable').length !== 1 ||
    clean($('#taxHistoryTable thead').text()).replaceAll(' ', '') !==
      'TAXYEARRECEIPTTAXAMTTAXPAIDDATELASTPAID'
  )
    throw Error('Missing tax history')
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
      !/^20\d{2}$/.test(y) ||
      !/^\d+$/.test(num) ||
      (y >= rows.at(-1).year && !rows.some((r) => r.year === y && r.receipt === num))
    )
      throw invalidSourceRecord;
    amounts[y] = { receipt: num, tax: dollars(amt) }
  }
  if (rows.some((row) => !Object.hasOwn(amounts, row.year))) throw invalidSourceRecord;
  return amounts
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [search, ...cards] = input.captures.captures
  const req = search?.request
  const m =
    /^search%5B6%5D=(\d{3}[A-Z]?)&search%5B8%5D=([A-Z]?)&search%5B9%5D=(\d{3})\.(\d\d)&search%5B11%5D=$/.exec(
      req?.body,
    )
  const id = m?.slice(1).join('') + '000'
  if (
    !pin.test(id) ||
    req.body !== form(id) ||
    req.url !== root + 'search.php' ||
    req.method !== 'POST' ||
    req.headers?.['content-type'] !== 'application/x-www-form-urlencoded' ||
    search.name !== 'search' ||
    req.multiValueQueryString
  )
    throw invalidSourceRecord;
  const rows = table(cheerio.load(await readCapture('search')), id)
  if (cards.length !== rows.length) throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function source(c) {
    const request = 'request_' + c.name.replaceAll('-', '_')
    const doc = input.capture_documents?.[c.name]
    if (!doc) throw Error('Missing embedded trustee evidence')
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
  let baseline
  for (const [i, row] of rows.entries()) {
    const card = cards[i],
      q = card.request?.multiValueQueryString
    if (
      card.name !== 'card-' + row.year ||
      card.request?.url !== root + 'taxcard.php' ||
      card.request.method !== 'GET' ||
      Object.keys(q).length !== 1 ||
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
      clean(repeatedId).replaceAll(' ', '') !== id ||
      JSON.stringify(taxSite(repeatedSite)) !== JSON.stringify(row.site)
    )
      throw invalidSourceRecord;
    const amounts = history($, rows)
    if (baseline && JSON.stringify(baseline) !== JSON.stringify(amounts))
      throw Error('Inconsistent annual amounts')
    baseline = amounts
    const land = dollars(field($, 'LAND')),
      building = dollars(field($, 'IMPROVEMENTS')),
      total = dollars(field($, 'TOTAL PROPERTY'))
    if (land + building !== total) throw Error('Tax appraisal conflict')
    const request = await source(card)
    const name = 'tax_' + row.year,
      file = 'file_' + row.year
    await writeJson(file, {
      name: 'Robertson County Trustee ' + row.year + ' receipt ' + row.receipt,
      original_url: root + 'taxcard.php?id=' + row.key,
    })
    await cite('file', file, request)
    if (!i) {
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
        authority_name: 'Robertson County',
        authority_account_identifier: null,
        authority_category: 'County',
      })
      await link('property_has_tax_authority', 'property', 'tax_authority')
      for (const type of ['property', 'normalized_address', 'tax_authority']) {
        await cite(type, type, searchReq)
        await cite(type, type, request)
      }
    }
    await link('property_has_file', 'property', file)
    await writeJson(name, {
      tax_year: Number(row.year),
      property_land_amount: land,
      property_building_amount: building,
      // Greenbelt farm and forest valuations can be use values. Only
      // classify the total as market value on ordinary residential cards.
      ...(field($, 'TYPE') === 'RESIDENTIAL' ? { property_market_value_amount: total } : {}),
      property_assessed_value_amount: dollars(field($, 'ASSESSED VALUE')),
      yearly_tax_amount: amounts[row.year].tax,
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

  // The Robertson search lists recent cards only. Each card repeats the
  // complete year/receipt/levy table, including earlier unlinked receipts.
  // Cite the newest card for those years. Never backfill its valuations.
  for (const [year, item] of Object.entries(baseline)) {
    if (rows.some((r) => r.year === year)) continue
    const key = 'tax_' + year
    await writeJson(key, {
      tax_year: Number(year),
      yearly_tax_amount: item.tax,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    })
    await cite('tax', key, 'request_card_' + rows[0].year)
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file_' + rows[0].year)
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
