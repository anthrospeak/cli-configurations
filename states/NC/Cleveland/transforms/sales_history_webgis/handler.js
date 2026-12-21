const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const valid = (id) => typeof id === 'string' && /^[1-9]\d{0,5}$/.test(id)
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
    county_name: 'Cleveland',
    state_code: 'NC',
    country_code: 'US',
    postal_code: clean(zip).slice(0, 5) || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
const base = 'https://www.webgis.net/nc/Cleveland/'
const paths = { card: 'PropertyCard.php', detail: 'getParcelData.php' }
function readCard(html, detail, id, load) {
  const $ = load(html)
  const pages = $('pre')
    .toArray()
    .map((e, index) => {
      const page = $(e).text().replace(/\r/g, '')
      const ids = [...page.matchAll(/PARCEL ID\.\.\s*(\S+)/g)]
      if (
        ids.length !== 1 ||
        ids[0][1] !== id ||
        !page.includes('CLEVELAND COUNTY') ||
        !page.includes('PROPERTY CARD') ||
        Number(page.match(/PAGE +(\d+)/)?.[1]) !== index + 1
      )
        throw invalidSourceRecord;
      return page
    })
  if (
    !valid(id) ||
    !pages.length ||
    $('title').text().trim() !== 'Cleveland County NC Property Card' ||
    detail.pid !== id ||
    !Array.isArray(detail.addresses) ||
    detail.addresses.length > 1
  )
    throw invalidSourceRecord;
  const text = pages.join('\n')
  const year = Number(text.match(/FOR YEAR (\d{4})/)?.[1])
  if (
    !(year >= 1900 && year < 2100) ||
    pages.some((page) => !page.includes('FOR YEAR ' + year)) ||
    !/^PARCEL STATUS\.\.\. ACTIVE\s/m.test(text) ||
    !text.includes('TOTAL PARCEL VALUES----')
  )
    throw invalidSourceRecord;
  const lines = text.split('\n')
  const loc = lines.filter((l) => l.slice(32, 43) === 'LOCATION...')
  if (loc.length !== 1) throw Error('Expected one site location')
  // The separate field at column 87 also carries ETJ jurisdictions, not a postal city.
  const line = clean(loc[0].slice(44, 86))
  if (
    !Array.isArray(detail.combines) ||
    !Array.isArray(detail.splits) ||
    detail.combines.some((r) => r.parcel !== id) ||
    detail.splits.some((r) => r.parent !== id)
  )
    throw invalidSourceRecord;
  const address = situs(line)
  for (const other of detail.addresses)
    if (clean(other) !== line) throw Error('WebGIS address disagrees with card')
  for (const l of lines.filter((l) => l.startsWith(' LOCATION #.....'))) {
    const other = clean(l.slice(25, 77))
    if (other && other !== line) throw Error('Improvement address disagrees with card')
  }
  const idx = lines.findIndex((l) => l.slice(32, 43) === 'LEGAL DESC:')
  if (idx < 0) throw Error('Missing legal block')
  const legal = clean(lines[idx].slice(43, 75) + ' ' + lines[idx + 1].slice(43, 75)) || null
  const main = new Set([...text.matchAll(/IMPROVEMENT # +(\d+) +MAJOR IMPR/g)].map((m) => m[1]))
  if (main.size > 1) throw Error('Multiple major improvements')
  const building = main.size
    ? text
        .split(/IMPROVEMENT # +\d+ +MAJOR IMPR[^\n]*/)
        .slice(1)
        .map((s) => s.split(/IMPROVEMENT #/)[0])
        .join('\n')
    : ''
  const property = {
    parcel_identifier: id,
    property_type: building ? 'Building' : 'LandParcel',
    property_legal_description_text: legal,
  }
  if (/\bLIFE ESTATE\b/.test(legal)) property.ownership_estate_type = 'LifeEstate'
  if (/DESCRIPTION +RESIDENTIAL *$/m.test(text)) property.property_usage_type = 'Residential'
  if (/IMPROVEMENT # +\d+/.test(text)) property.build_status = 'Improved'
  const years = building.match(/ACT\/EFF YR\/AGE\.\. +(\d{4}) +(\d{4})/)
  if (years) {
    if (
      Number(years[1]) < 1600 ||
      Number(years[2]) < 1600 ||
      Number(years[1]) > year ||
      Number(years[2]) > year
    )
      throw invalidSourceRecord;
    property.property_structure_built_year = Number(years[1])
    property.property_effective_built_year = Number(years[2])
  }
  if (/SINGLE FAMILY DWELL/.test(building)) property.number_of_units = 1
  const location = {
    block: legal?.match(/\bBLK +([A-Z0-9]+)/)?.[1] || null,
    lot: legal?.match(/^(?:#|LOT +)(\d+)(?= |PB|$)/)?.[1] || null,
    range: null,
    section: legal?.match(/\bSEC +([A-Z0-9]+)/)?.[1] || null,
    township: clean(text.match(/TOWNSHIP\.\.\. +([^\n]+)/)?.[1]) || null,
  }
  return {
    detail,
    text,
    lines,
    building,
    year,
    address,
    property,
    location,
    names: [lines.find((l) => l.includes('PARCEL ID..')).slice(0, 32), loc[0].slice(0, 32)],
  }
}
function transfers({ text, detail }) {
  const body = text
    .split(
      /DEED BK\/PAGE +SALE DATE +SALES INSTRUMENT +DISQUALIFIED +SALE AMOUNT +STAMP AMOUNT +DEED NAME/,
    )[1]
    ?.split(/-+ +LAND SEGMENTS/)[0]
  if (!body) throw Error('Missing sales history')
  const result = []
  for (const row of body.split('\n')) {
    if (!row.trim() || row.startsWith('DEATH STATE:')) continue
    const date = row
      .slice(14, 24)
      .trim()
      .match(/^(\d{1,2})\/(\d\d)\/(\d{4})$/)
    if (!date) throw invalidSourceRecord;
    const type = clean(row.slice(26, 42))
    const reason = clean(row.slice(43, 58))
    if (
      ['*INVALID', 'PARENT PARCEL', 'PLATBOOK', 'SPLIT/NO SALE'].includes(type) ||
      reason === 'SPLIT/NO SALE'
    )
      continue
    if (
      !/^(?:SALE|DEED|WILL|ESTATE|DEATH REPORT|QUIT CLAIM DEE|TRUSTEES DEED|CORRECTED DEED|WARRANTY DEED|GIFT DEED)$/.test(
        type,
      )
    )
      throw invalidSourceRecord;
    const day = date[3] + '-' + date[1].padStart(2, '0') + '-' + date[2]
    if (
      day <= '1900-01-01' ||
      day >= '2100-01-01' ||
      !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day
    )
      throw invalidSourceRecord;
    const [book, page] = row.slice(0, 14).trim().split(/ +/)
    const reference = book + ' ' + page
    const matches = detail.combines.filter(
      (r) => r.deed === reference && r.xferdate?.date?.slice(0, 10) === day,
    )
    // A death date by itself is not a transfer. Require the parcel's own XFR entry.
    if (type === 'DEATH REPORT' && !matches.some((r) => r.xfertype === 'XFR')) continue
    const shared =
      detail.splits.some((r) => r.deed === reference) || matches.some((r) => r.xfertype === 'CMB')
    const sale = { ownership_transfer_date: day }
    // Stamp amount is a separate column. Do not allocate a multi-parcel price or partial-interest amount.
    const price = row.slice(58, 70).trim()
    if (price && !/^\d{1,3}(?:,\d{3})*$/.test(price)) throw invalidSourceRecord;
    if (
      !shared &&
      reason === 'QUALIFIED' &&
      !/(?:MULTI|ADDITIONAL|OTHER) PARCEL|MULTIPLE LOTS/.test(row) &&
      Number(price.replace(/,/g, '')) > 0
    )
      sale.purchase_price_amount = Number(price.replace(/,/g, ''))
    const deed = book && page && !/^0+$/.test(book) && !/^0+$/.test(page) ? { book, page } : null
    result.push({ sale, deed, corroborated: matches.some((r) => r.xfertype === 'XFR') })
  }
  return result.sort((a, b) => b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date))
}
import { load } from 'cheerio'
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const id = caps.find((c) => c.name === 'card')?.request.multiValueQueryString?.pid?.[0]
  if (
    caps.length !== 2 ||
    !valid(id) ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier].some((x) => x != null && x !== id)
  )
    throw invalidSourceRecord;
  for (const [name, path] of Object.entries(paths)) {
    const req = caps.find((c) => c.name === name)?.request
    if (
      req?.url !== base + path ||
      req.method !== 'GET' ||
      JSON.stringify(req.multiValueQueryString) !== JSON.stringify({ pid: [id] })
    )
      throw invalidSourceRecord;
    await writeJson('source_http_request_' + name, req)
  }
  const data = readCard(await readCapture('card'), JSON.parse(await readCapture('detail')), id, load)
  const { property, address, location, text, building, names } = data
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  async function put(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_card')
    return name
  }
  await put('property', property)
  await put('normalized_address', address)
  await link('normalized_address_has_source_http_request', 'normalized_address', 'source_http_request_detail')
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', location)
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Cleveland County property card ' + id,
    original_url: base + paths.card + '?pid=' + id,
  })
  await link('property_has_file', 'property', 'file')

  const history = transfers(data)
  if (!history.length) throw Error('No transfers')
  for (const [i, { sale, deed, corroborated }] of history.entries()) {
    const key = await put('sales_history', sale, 'sales_history_' + i)
    if (corroborated) await link('sales_history_has_source_http_request', key, 'source_http_request_detail')
    if (i === 0) await link('property_has_sales_history', 'property', key)
    if (i === 0) await link('sales_history_has_file', key, 'file')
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
