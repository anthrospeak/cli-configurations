const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const valid = (id) => typeof id === 'string' && /^[1-9]\d{5}$/.test(id)
function situs(raw, unit = '', city = '', zip = '') {
  const line = clean(raw)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*) (ST|RD|LN|CT|DR|TRL|CIR|BLVD|AVE|PKWY|WAY|PL|HWY|TER|LOOP|PATH|RUN|EXT|CV|PT|XING)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |APT |STE |SUITE |#)\s*([A-Z0-9-]+))?$/.exec(
      line,
    )
  const bad =
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NO NAME|NO STREET|NO SITUS|NONE|NA|N A|UNK|NULL|UNAVAILABLE|VACANT|UNDEFINED|TBD|TBA|PENDING|VARIOUS|NOT AVAILABLE|NOT ASSIGNED|NOT PROVIDED|ADDRESS|MULTIPLE|UNDETERMINED|PLACEHOLDER|PO BOX|P O BOX|AND|OR)\b/
  const separate = clean(unit).replace(/^(?:APT |STE |UNIT |SUITE |#)\s*/, '')
  const key = separate || m?.[6]
  if (
    !m ||
    bad.test(line) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:\d+|UNIT|APT|STE|LOT|SUITE|BLDG)\b/.test(m[3]) ||
    (m[6] && separate && m[6] !== separate) ||
    (clean(unit) && !separate) ||
    (key && (!/^[A-Z0-9][A-Z0-9-]*$/.test(key) || bad.test(key) || /^0+$/.test(key))) ||
    (clean(city) && (!/^[A-Z][A-Z '-]+$/.test(clean(city)) || bad.test(clean(city)))) ||
    (clean(zip) && !/^2[78]\d{3}(?:-?\d{4})?$/.test(clean(zip)))
  )
    throw invalidSourceRecord;
  const plus = clean(zip).replace('-', '').slice(5)
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: key || null,
    route_number: null,
    city_name: clean(city) || null,
    county_name: 'Rockingham',
    state_code: 'NC',
    country_code: 'US',
    postal_code: clean(zip).slice(0, 5) || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
const base = 'https://www.ustaxdata.com/nc/rockingham/'
const amount = (v) => {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(v)) throw Error('Invalid amount: ' + v)
  return Number(v.replace(/,/g, ''))
}
function table(html, load, title) {
  const $ = load(html)
  if (!clean($('title').text()).startsWith('ROCKINGHAM COUNTY TAX RECORD APPLICATION - ' + title))
    throw invalidSourceRecord;
  const rows = $('tr')
    .toArray()
    .filter((r) => !$(r).find('table').length)
    .map((r) =>
      $(r)
        .children('td')
        .toArray()
        .map((c) => clean($(c).text())),
    )
  function row(label, offset = 0) {
    const hits = rows.filter((r) => r[0] === label)
    if (hits.length !== 1) throw Error('Missing or repeated ' + label)
    return rows[rows.indexOf(hits[0]) + offset]
  }
  function block(label) {
    const headers = $('td')
      .toArray()
      .filter((c) => !$(c).find('table').length && clean($(c).text()) === label)
    if (headers.length !== 1) throw Error('Missing or ambiguous ' + label)
    return $(headers[0])
      .closest('table')
      .next('table')
      .find('td')
      .toArray()
      .map((c) => clean($(c).text()))
      .filter(Boolean)
  }
  return { $, row, block, field: (label) => row(label)[1] }
}
async function collect(id, read, load) {
  if (!valid(id)) throw invalidSourceRecord;
  const parcel = { parcelID: [id] }
  const a = table(await read('account', 'account.cfm', parcel), load, 'ACCOUNT INFORMATION')
  const year = Number(
    clean(a.$('body').text()).match(/ALL VALUES DISPLAYED FOR (20\d\d) ARE SUBJECT TO CHANGE/)?.[1],
  )
  const pin = a.field('PIN')
  if (!year || a.field('PARCEL ID NO.') !== id || !/^\d{4} \d\d \d\d \d{4} \d\d$/.test(pin))
    throw invalidSourceRecord;
  const lines = a.block('PROPERTY LOCATION ADDRESS')
  if (lines.length !== 1) throw Error('Expected one property site')
  const street = lines[0]
  const address = situs(street)
  const legal = clean(a.field('LEGAL DESC').padEnd(25, ' ') + a.row('LEGAL DESC', 1)[1]) || null
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  const location = {
    township: null,
    range: null,
    section: null,
    block: legal?.match(/\bBLK (\w+)/)?.[1] || null,
    lot: legal?.match(/\bLOT (\d+)\b/)?.[1] || null,
  }
  const use = a.field('LAND USE DESC')
  if (use === 'SINGLE FAMILY RES') {
    property.property_usage_type = 'Residential'
    property.number_of_units = 1
    property.property_type = 'Building'
  }
  const out = { property, location, address, year, names: a.block('PROPERTY OWNER') }
  // SALE
  const day = a.field('SOLD DATE')
  if (day && day !== '0' && day !== '1899-12-30') {
    if (
      !/^\d{4}-\d\d-\d\d$/.test(day) ||
      day <= '1900-01-01' ||
      day > year + '-12-31' ||
      !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day
    )
      throw invalidSourceRecord;
    // This account has no allocation field or disqualification reason for the sold amount.
    out.sale = { ownership_transfer_date: day }
    const m = /^(\d+) *\/ *(\d+)$/.exec(a.field('DEED BK/PG'))
    if (m && Number(m[1]) && Number(m[2]) && a.field('DEED YEAR') === day.slice(0, 4))
      out.deed = { book: m[1], page: m[2] }
  }
  if (!out.sale) throw invalidSourceRecord;
  // END
  return out
}
import { load } from 'cheerio'
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const id = caps.find((c) => c.name === 'account')?.request.multiValueQueryString?.parcelID?.[0]
  if ([input.parcel?.parcel_identifier, input.captures.request_identifier].some((v) => v != null && v !== id))
    throw invalidSourceRecord;
  const used = new Set()
  const src = (k) => 'source_http_request_' + k
  async function read(name, path, q) {
    const req = caps.find((c) => c.name === name)?.request
    if (
      !req ||
      req.method !== 'GET' ||
      req.url !== base + path ||
      Object.keys(req.multiValueQueryString || {}).length !== Object.keys(q).length ||
      Object.keys(q).some((k) => JSON.stringify(req.multiValueQueryString[k]) !== JSON.stringify(q[k]))
    )
      throw Error('Unexpected request ' + name)
    used.add(name)
    await writeJson(src(name), req)
    return readCapture(name)
  }
  const data = await collect(id, read, load)
  if (used.size !== caps.length) throw Error('Unexpected extra captures')
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function put(type, value, name = type, sources = ['account']) {
    await writeJson(name, value)
    for (const k of sources) await link(type + '_has_source_http_request', name, src(k))
    return name
  }
  await put('property', data.property)
  await put('normalized_address', data.address)
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', data.location)
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Rockingham County assessment ' + id,
    original_url: base + 'account.cfm?parcelID=' + id,
  })
  await link('property_has_file', 'property', 'file')

  if (data.sale) {
    await put('sales_history', data.sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    await link('sales_history_has_file', 'sales_history', 'file')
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
  const other = new Set(["bill#","building","land","list#"])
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
