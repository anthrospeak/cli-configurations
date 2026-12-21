import { load } from 'cheerio'
const clean = (v) => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const missing =
  /\b(?:ADDRESS|UNASSIGNED|UNNAMED|UNK|UNKNOWN|UNAVAILABLE|UNDEFINED|UNDETERMINED|NO NAME|NO SITUS|NO STREET|PENDING|NOT ASSIGNED|NOT AVAILABLE|MULTIPLE|VARIOUS|VACANT|NONE|NULL|REDACTED|SUPPRESSED|TBD|TBA|TEST|N\/?A|P ?O BOX|X+)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes =
  'Aly Ave Bch Blvd Brk Cir Cmn Ct Cv Dr Ext Grn Hbr Hl Hts Hwy Ln Loop Mall Mdw Mews Park Path Pkwy Pl Plz Pt Rd Rdg Row Run Sq St Ter Tpke Trl Walk Way Xing'.split(
    ' ',
  )
function site(line, municipality, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9' -]+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    missing.test(line) ||
    /^9{4,}$/.test(m[1]) ||
    (m[3] && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(m[3]))
  )
    throw Error('Invalid situs or unit')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes.find((s) => s.toUpperCase() === last)
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (
    !suffix ||
    !/[A-Z]/.test(parts.join('')) ||
    parts.some(
      (x) =>
        direction.test(x) || /^(UNIT|APT|STE|SUITE|BLDG|LOT|FL|RM)$/.test(x),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: city,
    municipality_name: municipality,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    state_code: 'CT',
    country_code: 'US',
    county_name: 'Western Connecticut Planning Region',
  }
}
function day(value) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: 0:00| 12:00:00 AM)?$/.exec(value)
  if (!m) throw Error('Unsupported transfer date')
  const date = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (
    date <= '1900-01-01' ||
    date === '1970-01-01' ||
    date > '2026-12-31' ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw invalidSourceRecord;
  return date
}
// New Milford's assessor database, using its own parcel identifier (PID).
const url = 'https://gis.vgsi.com/newmilfordct/Parcel.aspx'
const valid = (id) => typeof id === 'string' && /^[1-9]\d{0,7}$/.test(id)
function parcel($, id) {
  function one(name) {
    const el = $('[id="' + name + '"]')
    if (el.length !== 1) throw Error('Missing or repeated ' + name)
    return el
  }
  const field = (name) => clean(one('MainContent_' + name).text())
  const street = field('lblLocation')
  if (
    !valid(id) ||
    clean(one('lblTownName').text()) !== 'NEW MILFORD,CT' ||
    field('lblPid') !== id ||
    one('MainContent_hdnPid').val() !== id ||
    field('lblTab1Title') !== street ||
    field('lblBldCount') !== '1' ||
    field('lblUseCodeDescription') !== 'SINGLE FAMILY' ||
    field('lblUseCodeDescription2') !== 'SINGLE FAMILY' ||
    !field('grdWebAddress').includes(
      'NO ADDITIONAL ADDRESSES AVAILABLE FOR THIS PARCEL',
    )
  )
    throw invalidSourceRecord;
  const m = /^(\d+)\/\s*\/\s*(\d+)\/\s*\/$/.exec(field('lblMblu'))
  if (!m || !/^\d+$/.test(field('lblAcctNum')))
    throw Error('Ambiguous map, lot, account or unit')
  // Town seal and the Owner of Record block do not supply situs city or ZIP.
  const address = site(street, 'NEW MILFORD', null, null)
  if (address.unit_identifier) throw invalidSourceRecord;
  const refs = [
    ...$('script')
      .text()
      .matchAll(/window\.open\("((?:\/cards\/)[^"]+)"\)/gi),
  ]
  if (
    refs.length !== 1 ||
    refs[0][1] !== '/cards/NewmilfordCTCards//' + id + '.pdf'
  )
    throw invalidSourceRecord;
  function rows(name, headers) {
    const lines = one('MainContent_grd' + name)
      .find('tr')
      .toArray()
      .map((tr) =>
        $(tr)
          .children('th,td')
          .toArray()
          .map((x) => clean($(x).text())),
      )
    if (
      lines.shift()?.join('|') !== headers ||
      !lines.length ||
      lines.some((r) => r.length !== headers.split('|').length)
    )
      throw Error('Changed ' + name + ' table')
    return lines
  }
  return {
    address,
    street,
    account: field('lblAcctNum'),
    map: m[1],
    lot: m[2],
    zone: field('lblZone'),
    pdf: 'https://gis.vgsi.com' + refs[0][1],
    field,
    rows,
  }
}
function dollars(v) {
  if (!/^\$(?:0|[1-9]\d{0,2}(?:,\d{3})*)$/.test(v))
    throw Error('Invalid currency')
  return Number(v.slice(1).replace(/,/g, ''))
}
function transfers({ field, rows }) {
  const sales = rows(
    'Sales',
    'OWNER|SALE PRICE|CERTIFICATE|BOOK & PAGE|INSTRUMENT|SALE DATE',
  )
  const current = [
    'lblOwner',
    'lblPrice',
    'lblCertificate',
    'lblBp',
    'lblInstrument',
    'lblSaleDate',
  ].map(field)
  if (current.some((v, i) => sales[0][i] !== v))
    throw invalidSourceRecord;
  const refs = new Set()
  let last
  return sales.map(
    ([owner, price, certificate, reference, instrument, raw]) => {
      const date = day(raw)
      if ((last && date > last) || refs.has(reference))
        throw invalidSourceRecord;
      refs.add(reference)
      last = date
      const amount = dollars(price)
      if (!owner || !reference) throw Error('Incomplete transfer')
      const row = { ownership_transfer_date: date }
      // A multiple-parcel consideration cannot be assigned to one parcel.
      if (
        amount > 0 &&
        !/MULTI[ -]?(?:PARCEL|LOT)|BULK|PACKAGE|VARIOUS|ET AL PARCEL|MULTIPLE (?:PROPERTIES|LOTS)|INCLUDES OTHER/i.test(
          [owner, certificate, reference, instrument].join(' '),
        )
      )
        row.purchase_price_amount = amount
      return row
    },
  )
}
async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  async function source(c) {
    const key = 'source_http_request_' + c.name
    await writeJson(key, c.request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[c.name],
    )
    return key
  }
  async function emit(type, obj, relation = type, key = type, src = primary) {
    await writeJson(key, obj)
    await link(type + '_has_source_http_request', key, src)
    if (relation) await link('property_has_' + relation, 'property', key)
    return key
  }

  const caps = input.captures.captures,
    c = caps[0],
    req = c?.request,
    q = req?.multiValueQueryString,
    id = q?.pid?.[0]
  if (
    !valid(id) ||
    caps.length !== 1 ||
    c?.name !== 'parcel' ||
    c.type !== 'html' ||
    c.path !== 'captures/parcel.html' ||
    req.url !== url ||
    req.method !== 'GET' ||
    Object.keys(req).length !== 3 ||
    Object.keys(q).length !== 1 ||
    !Array.isArray(q.pid) ||
    q.pid.length !== 1 ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  if (input.captures.sourceUrl !== url + '?pid=' + id)
    throw invalidSourceRecord;
  const p = parcel(load(await readCapture('parcel')), id)
  const primary = await source(c)
  const property = {
    property_type: 'LandParcel',
    parcel_identifier: id,
    property_legal_description_text: null,
    property_usage_type: 'Residential',
    number_of_units: 1,
  }
  if (p.zone && !missing.test(p.zone)) property.zoning = p.zone
  await emit('property', property, null)
  await emit('normalized_address', p.address, 'address')
  await emit('location', {
    lot: p.lot,
    section: null,
    block: null,
    township: null,
    range: null,
  })
  await emit('file', {
    name: 'New Milford PID ' + id + '.html',
    original_url: url + '?pid=' + id,
  })
  // Only one primary sale and file link are permitted in Sales History.
  for (const [i, sale] of transfers(p).entries()) {
    const key = await emit(
      'sales_history',
      sale,
      i ? null : 'sales_history',
      'sales_history_' + (i + 1),
    )
    if (!i) await link('sales_history_has_file', key, 'file')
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
