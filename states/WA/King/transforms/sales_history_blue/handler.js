import * as cheerio from 'cheerio'
const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(street, zip, city) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street).toUpperCase(),
    )
  const z = /^(98\d{3})(?:-(\d{4}))?$/.exec(zip)
  if (
    !m ||
    !z ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /^[-0]+$/.test(m[6]) ||
    /\b(UNKNOWN|NO ADDRESS|NO SITUS|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|UNNAMED|UNDETERMINED|REDACTED|WITHHELD|UNNUMBERED|NO NAME|INVALID|NOT AVAILABLE|TBD|PENDING|NONE|NULL|N A|NA|UNK|XXX+|VACANT|APT|STE|SUITE|UNIT|PO BOX|P O BOX)\b/.test(
      [m[3], m[6]].join(' '),
    ) ||
    /\b(N|S|E|W|NE|NW|SE|SW)\b/.test(m[3])
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: city,
    state_code: 'WA',
    county_name: 'King',
    country_code: 'US',
    postal_code: z[1],
    plus_four_postal_code: z[2] || null,
    route_number: null,
  }
}
const base = 'https://blue.kingcounty.com/Assessor/eRealProperty/'
function one($, id) {
  const item = $('[id="cphContent_' + id + '"]')
  if (item.length !== 1) throw Error('Missing or repeated ' + id)
  return item
}
function fields($, name) {
  const out = Object.create(null)
  one($, 'DetailsView' + name)
    .find('tr')
    .each((_, tr) => {
      const cells = $(tr).children('td')
      const label = clean(cells.first().text())
      if (cells.length !== 2 || !label || label in out)
        throw Error('Unexpected or duplicate ' + name + ' field ' + label)
      out[label] = clean(cells.last().text())
    })
  return out
}
function checkPage($, page, id) {
  const dashboard = page === 'Dashboard'
  if (
    !/^\d{10}$/.test(id) ||
    /^0+$/.test(id) ||
    $('form#frmMain').length !== 1 ||
    $('form#frmMain').attr('action') !== './' + page + '.aspx?ParcelNbr=' + id
  )
    throw invalidSourceRecord;
  const header = fields($, dashboard ? 'DashboardHeader' : 'Parcel')
  const parcel = header[dashboard ? 'Parcel Number' : 'Parcel']
  if (
    parcel !== id.slice(0, 6) + '-' + id.slice(6) ||
    (!dashboard && one($, 'HiddenFieldParcel').attr('value') !== id)
  )
    throw invalidSourceRecord;
  const raw = header['Site Address']
  const parts = /^(.+) (98\d{3}(?:-\d{4})?)$/.exec(raw)
  if (!parts) throw Error('Missing or ambiguous property site')
  // Jurisdiction is a taxing jurisdiction. No situs city appears in this report.
  const situs = address(parts[1], parts[2], null)
  return { raw, situs, parcel_identifier: parcel.replace('-', '') }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const pages = ['Detail'],
    captures = input.captures.captures
  if (captures.length !== pages.length)
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({
      type,
      from,
      to,
      name: 'relationship_' + from + '_' + to,
    })
  const docs = {}
  let record
  for (const page of pages) {
    const name = page.toLowerCase(),
      req = captures.find((c) => c.name === name)?.request
    const q = req?.multiValueQueryString
    if (
      req?.method !== 'GET' ||
      req.url !== base + page + '.aspx' ||
      Object.keys(q || {}).join() !== 'ParcelNbr' ||
      !Array.isArray(q.ParcelNbr) ||
      q.ParcelNbr.length !== 1 ||
      typeof q.ParcelNbr[0] !== 'string'
    )
      throw Error('Unexpected assessor source')
    docs[name] = cheerio.load(await readCapture(name))
    const r = checkPage(docs[name], page, q.ParcelNbr[0])
    if (
      record &&
      (record.raw !== r.raw || record.parcel_identifier !== r.parcel_identifier)
    )
      throw invalidSourceRecord;
    record = r
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    if (input.capture_documents?.[name])
      await link(
        'source_http_request_has_source_document',
        key,
        input.capture_documents[name],
      )
  }
  const $ = docs.detail
  async function emit(type, data, key = type, sources = ['detail']) {
    await writeJson(key, data)
    for (const src of sources)
      await link(
        type + '_has_source_http_request',
        key,
        'source_http_request_' + src,
      )
    return key
  }
  async function attach(type, data, key = type, sources) {
    await emit(type, data, key, sources)
    await link('property_has_' + type, 'property', key)
  }
  const { situs, parcel_identifier } = record
  const meta = fields($, 'Parcel2'),
    land = fields($, 'Land'),
    system = fields($, 'LandSystem')
  if (
    meta['Property Type'] !== 'R' ||
    !/^Single Family\b/i.test(land['Present Use']) ||
    /(?:Page\$|Select\$)/.test($('#cphContent_DetailsViewResBldg').html() || '')
  )
    throw Error('Expected a single residential building report')
  const b = fields($, 'ResBldg')
  const units = num(b['Living Units']),
    year = num(b['Year Built'])
  if (
    units !== 1 ||
    num(b['Building Number']) !== 1 ||
    year < 1700 ||
    year > 2100
  )
    throw invalidSourceRecord;
  const legalBase = 'FormViewLegalDescription_LabelLegalDescription'
  const legal = clean(one($, legalBase).text())
  const lot = clean(one($, legalBase + 'Lot').text()) || null,
    block = clean(one($, legalBase + 'Block').text()) || null
  if (
    (meta['Plat Lot / Unit Number'] || null) !== lot ||
    (meta['Plat Block / Building Number'] || null) !== block
  )
    throw invalidSourceRecord;
  const plss = /^(?:NW|NE|SE|SW)-(\d+)-(\d+)-(\d+)$/.exec(
    meta['Quarter-Section-Township-Range']?.replace(/\s/g, ''),
  )
  if (!plss) throw Error('Unrecognized survey location')
  const sources = Object.keys(docs)
  await emit('normalized_address', situs, 'normalized_address', sources)
  await emit('property', {
    parcel_identifier,
    property_legal_description_text: legal || null,
    property_type: 'Building',
    property_usage_type: 'Residential',
    build_status: 'Improved',
    number_of_units: units,
    property_structure_built_year: year,
    zoning: system.Zoning || null,
  })
  await link('property_has_address', 'property', 'normalized_address')
  await attach('location', {
    block,
    lot,
    section: plss[1],
    township: plss[2],
    range: plss[3],
  })
  for (const page of pages) {
    const tag = page.toLowerCase()
    await attach(
      'file',
      {
        name: 'King County eReal Property ' + page,
        original_url: base + page + '.aspx?ParcelNbr=' + parcel_identifier,
      },
      'file_' + tag,
      [tag],
    )
  }
  function num(s) {
    if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s))
      throw Error('Invalid assessor number ' + s)
    const n = Number(s.replace(/[$,]/g, ''))
    if (!Number.isFinite(n) || n > Number.MAX_SAFE_INTEGER)
      throw Error('Out of range amount')
    return n
  }
  function grid(doc, id, columns, optional = false) {
    if (optional && !doc('#cphContent_GridView' + id).length) return []
    const trs = one(doc, 'GridView' + id)
      .find('tr')
      .toArray()
    const cells = (tr) =>
      doc(tr)
        .children('th,td')
        .toArray()
        .map((td) => clean(doc(td).text()))
    if (!trs.length || cells(trs.shift()).join('|') !== columns)
      throw Error('Unexpected ' + id + ' columns')
    const rows = trs.map(cells)
    if (rows.some((r) => r.length !== columns.split('|').length))
      throw invalidSourceRecord;
    return rows
  }
  function date(s) {
    const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s)
    if (!m || m[3] < '1800' || /^0?1\/0?1\/1900$/.test(s))
      throw Error('Invalid document date')
    const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    if (new Date(iso + 'T00:00:00Z').toISOString().slice(0, 10) !== iso)
      throw invalidSourceRecord;
    return iso
  }
  const sales = grid(
    $,
    'Sales',
    'Excise Number|Recording Number|Document Date|Sale Price|Seller Name|Buyer Name|Instrument|Sale Reason',
    false,
  )
  if (!sales.length) throw noPublishedTransfer;
  const recorded = new Set()
  for (const [i, row] of sales.entries()) {
    const [excise, recording, day, price, seller, buyer, instrument, reason] =
      row
    const number = /^0+$/.test(recording) ? '' : recording
    if (number && (!/^\d{8,18}$/.test(number) || recorded.has(number)))
      throw Error('Conflicting recording number')
    if (number) recorded.add(number)
    for (const [field, id] of [
      ['ByRecordingNumber', recording],
      ['Sale', excise],
    ]) {
      const anchor = $('#cphContent_GridViewSales_HyperLink' + field + '_' + i)
      if (
        anchor.length > 1 ||
        (anchor.length &&
          ((anchor.attr('href') &&
            !anchor.attr('href').endsWith('cfn=' + id)) ||
            clean(anchor.text()) !== id))
      )
        throw invalidSourceRecord;
    }
    const sale = { ownership_transfer_date: date(day) }
    if (
      price &&
      !/multi[ -]?(?:parcel|property|account)|multiple (?:lots|properties|parcels|accounts)|assemblage|bulk sale/i.test(
        row.join(' '),
      )
    )
      sale.purchase_price_amount = num(price)
    const key = 'sales_history_' + (i + 1)
    await emit('sales_history', sale, key)
    // Sales History permits one primary transfer. All rows retain source links.
    if (i === 0) {
      if (sales.some((s) => date(s[2]) > sale.ownership_transfer_date))
        throw invalidSourceRecord;
      await link('property_has_sales_history', 'property', key)
      await link('sales_history_has_file', key, 'file_detail')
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["dashboard"])
  const captures = archive.captures.filter(capture => !other.has(capture.name))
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
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
