import * as cheerio from 'cheerio'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|LN|LANE|LP|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street),
    )
  const unit = clean(sub).replace(/^(?:# ?|UNIT |APT |STE |SUITE )/, '')
  const town = clean(city),
    postal = clean(zip)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /\b(N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE|LOT|BLDG|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(NO ADDRESS|NO SITE|NO SITUS|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNNAMED|UNAVAILABLE|NOT AVAILABLE|INVALID|REDACTED|WITHHELD|NO NAME|TBD|NONE|NULL|N A|NA|UNK|XXX+|VACANT|MULTIPLE|PENDING)\b/.test(
      [m[3], town, unit, m[6]].join(' '),
    ) ||
    (unit && m[6] && m[6] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    /^[-0]+$/.test(unit || m[6]) ||
    (town && !/^[A-Z][A-Z '-]+$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      COURT: 'Ct',
      LANE: 'Ln',
      LP: 'Loop',
    }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || m[6] || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Thurston',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}
const pages = ['basic', 'sales', 'account']
const origin = 'https://tcproperty.co.thurston.wa.us'
function request(page, id) {
  if (typeof id !== 'string' || !/^(?!0+$)\d{11}$/.test(id))
    throw invalidSourceRecord;
  if (page === 'account')
    return {
      method: 'GET',
      url: origin + '/ascendweb/parcelinfopaytaxes.aspx',
      multiValueQueryString: { parcel_number: [id] },
    }
  return {
    method: 'GET',
    url: origin + '/propsql/' + page + '.asp',
    multiValueQueryString: { fe: ['PR'], pn: [id] },
  }
}
function href(page, id) {
  const req = request(page, id)
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, [v]]) => k + '=' + v)
      .join('&')
  )
}
const text = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function rows($, scope = 'tr') {
  return $(scope)
    .toArray()
    .map((tr) =>
      $(tr)
        .children('th,td')
        .toArray()
        .map((c) => text($(c).text())),
    )
}
function single(values, label) {
  if (values.length !== 1 || !values[0])
    throw Error('Missing or ambiguous ' + label)
  return values[0]
}
function field(table, label) {
  return single(
    table.filter((r) => r[0] === label).map((r) => r[1]),
    label,
  )
}
function parsePage($, page, id, previous) {
  const table = page === 'account' ? [] : rows($)
  const record = previous || { id, docs: {} }
  if (page === 'account') {
    // A+ links this parcel's own Property Account Summary. Read only the
    // labeled site header after checking the exact tab URL and parcel.
    const get = (k) =>
      single(
        $('#MainContent_m' + k)
          .toArray()
          .map((e) => text($(e).text())),
        k,
      )
    const m = /^(.+?)\s*,\s*([^,]+), WA (98\d{3}(?:-\d{4})?)$/.exec(
      get('SitusAddress'),
    )
    if (
      get('ParcelNumber') !== id ||
      !m ||
      clean(m[1]) !== record.street ||
      clean(m[2]) !== record.site.city_name
    )
      throw invalidSourceRecord;
    record.site = address(m[1], null, m[2], m[3])
  } else {
    const header = single(
      $('b')
        .toArray()
        .map((e) => text($(e).text()))
        .filter((t) => /^Property:/.test(t)),
      'property number',
    )
    if (
      header !== 'Property: ' + id ||
      !$('th')
        .toArray()
        .some((e) => clean($(e).text()) === page.toUpperCase() + ' INFORMATION')
    )
      throw invalidSourceRecord;
    if (page === 'basic') {
      const line = /^([^,]+),\s*([^,]+)$/.exec(field(table, 'Situs Address:'))
      if (!line) throw Error('Missing or ambiguous property street')
      record.street = clean(line[1])
      record.site = address(line[1], null, line[2], null)
      const links = $('a[href]')
        .toArray()
        .map((a) => $(a).attr('href'))
      for (const tab of pages.slice(1)) {
        const expected = href(tab, id)
        if (
          !links.includes(expected) &&
          !links.includes(expected.replace(origin + '/propsql/', ''))
        )
          throw Error('Missing parcel tab ' + tab)
      }
    }
  }
  record.docs[page] = $
  return record
}

const labels = {
  basic: 'property',
  sales: 'ownership history',
  account: 'property account summary',
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const id = caps.find((c) => c.name === 'basic')?.request
    ?.multiValueQueryString?.pn?.[0]
  if (
    caps.length !== pages.length ||
    input.captures.sourceUrl !== href('basic', id)
  )
    throw invalidSourceRecord;
  const edges = []
  const link = (type, from, to) =>
    edges.push({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type, refs = ['basic']) {
    await writeJson(key, value)
    for (const page of refs)
      await link(
        type + '_has_source_http_request',
        key,
        'source_http_request_' + page,
      )
    return key
  }
  async function attach(type, value, key, refs) {
    await emit(type, value, key, refs)
    await link('property_has_' + type, 'property', key || type)
  }
  let record
  for (const page of pages) {
    const req = caps.find((c) => c.name === page)?.request,
      q = req?.multiValueQueryString,
      want = request(page, id)
    if (
      req?.method !== 'GET' ||
      req.url !== want.url ||
      !q ||
      Object.keys(q).length !==
        Object.keys(want.multiValueQueryString).length ||
      Object.keys(want.multiValueQueryString).some(
        (k) =>
          JSON.stringify(q[k]) !==
          JSON.stringify(want.multiValueQueryString[k]),
      )
    )
      throw Error('Conflicting A+ request')
    record = parsePage(cheerio.load(await readCapture(page)), page, id, record)
    const key = 'source_http_request_' + page
    await writeJson(key, req)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[page],
    )
    await attach(
      'file',
      {
        name: 'Thurston County ' + labels[page] + ' ' + id,
        original_url: href(page, id),
      },
      'file_' + page,
      [page],
    )
  }
  const { site, docs } = record
  const basic = rows(docs.basic)
  const use = field(basic, 'Use Code:')
  const property = {
    parcel_identifier: id,
    property_type: use === '11 Single Unit' ? 'SingleFamily' : 'LandParcel',
    property_legal_description_text: field(basic, 'Abbreviated Legal:'),
  }
  if (field(basic, 'Property Type:') === 'RES')
    property.property_usage_type = 'Residential'
  if (field(basic, 'Property Type:') === 'MOB') {
    property.property_type = 'MobileHome'
    property.property_usage_type = 'Residential'
  }
  const legal = property.property_legal_description_text
  const plat = /\bPlat (.+?) (?:BLK|LT) /.exec(legal)
  if (plat) property.subdivision = plat[1]
  const units = basic.find((r) => r[0] === 'Total Living Units:')?.[1]
  if (/^[1-9]\d*$/.test(units)) property.number_of_units = Number(units)
  const survey = /^(\d\d?) (\d+[NS]?) (\d+[WE])$/.exec(
    field(basic, 'Sect/Town/Range:'),
  )
  if (survey)
    await attach('location', {
      section: survey[1],
      township: survey[2],
      range: survey[3],
      block: /\bBLK ([A-Z0-9]+) LT /.exec(legal)?.[1] || null,
      lot: /\bLT ([A-Z0-9]+) Document /.exec(legal)?.[1] || null,
    })
  await emit(
    'normalized_address',
    site,
    'normalized_address',
    pages.filter((p) => ['basic', 'basic_p', 'account'].includes(p)),
  )
  await link('property_has_address', 'property', 'normalized_address')

  function money(s) {
    if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s))
      throw Error('Invalid amount ' + s)
    const n = Number(s.replace(/[$,]/g, ''))
    if (!Number.isFinite(n)) throw Error('Invalid amount')
    return n
  }

  const transfers = [],
    seen = new Set()
  const columns = [
    'Sale Date',
    'Price',
    'Excise',
    'Sale Type',
    'Recording Number',
    'Seller',
    'Buyer',
    'Multiple parcel sale?',
    'Sale Verify',
  ]
  const history = rows(docs.sales)
  const empty = text(docs.sales('body').text()).includes(
    'No sales records on file.',
  )
  for (let i = 0; i < history.length; i++) {
    const title = history[i][0]
    if (!/^Sale number [0-9]+$/.test(title)) continue
    const n = Number(title.slice(12))
    if (
      !Number.isInteger(n) ||
      n < 1 ||
      (transfers.length && n !== transfers.at(-1).n - 1)
    )
      throw invalidSourceRecord;
    const fields = columns.map((name, j) => {
      const row = history[i + j + 1]
      if (row?.length !== 3 || row[0] || row[1] !== name)
        throw invalidSourceRecord;
      return row[2]
    })
    const [
      date,
      price,
      excise,
      type,
      instrument,
      seller,
      buyer,
      multi,
      verify,
    ] = fields
    const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date)
    if (!m || m[3] < '1901' || !['N', 'Y'].includes(multi))
      throw Error('Missing date or parcel flag')
    const iso = m[3] + '-' + m[1] + '-' + m[2]
    if (
      new Date(iso + 'T00:00:00Z').toISOString().slice(0, 10) !== iso ||
      (transfers.length && transfers.at(-1).sale.ownership_transfer_date < iso)
    )
      throw invalidSourceRecord;
    if (instrument && seen.has(instrument)) throw invalidSourceRecord;
    if (instrument) seen.add(instrument)
    const sale = { ownership_transfer_date: iso }
    if (multi === 'N' && price && money(price) > 0)
      sale.purchase_price_amount = money(price)
    transfers.push({ n, sale, excise, instrument, type, seller, buyer, verify })
  }
  if (
    !transfers.length !== empty ||
    history.filter((r) => r[1] === 'Sale Date').length !== transfers.length ||
    (transfers.length && transfers.at(-1).n !== 1)
  )
    throw invalidSourceRecord;
  if (empty) throw Error('No sales records on file')
  for (const [i, row] of transfers.entries()) {
    const { sale, excise, instrument, type } = row
    const key = 'sales_history_' + (i + 1)
    await emit('sales_history', sale, key, ['sales'])
    // The primary property edge is singular. Preserve every transfer and its evidence.
    if (!i) await link('property_has_sales_history', 'property', key)
    const file = 'file_sale_' + (i + 1)
    const name = [
      'Thurston transfer ' + row.n,
      type,
      instrument && 'Recording ' + instrument,
      excise && 'Excise ' + excise,
    ]
      .filter(Boolean)
      .join(' · ')
    await attach('file', { name, original_url: href('sales', id) }, file, [
      'sales',
    ])
    if (!i) await link('sales_history_has_file', key, file)
  }

  await emit('property', property, 'property', ['basic'])
  for (const edge of edges) await writeRelationship(edge)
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
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["card"])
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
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
