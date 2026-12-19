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
    throw Error('Ambiguous or missing Rockingham situs')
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
    throw Error('Unexpected Rockingham ' + title)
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
  if (!valid(id)) throw Error('Invalid parcel')
  const parcel = { parcelID: [id] }
  const a = table(await read('account', 'account.cfm', parcel), load, 'ACCOUNT INFORMATION')
  const year = Number(
    clean(a.$('body').text()).match(/ALL VALUES DISPLAYED FOR (20\d\d) ARE SUBJECT TO CHANGE/)?.[1],
  )
  const pin = a.field('PIN')
  if (!year || a.field('PARCEL ID NO.') !== id || !/^\d{4} \d\d \d\d \d{4} \d\d$/.test(pin))
    throw Error('Wrong parcel, PIN or valuation year')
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
      throw Error('Invalid last sold date')
    // This account has no allocation field or disqualification reason for the sold amount.
    out.sale = { ownership_transfer_date: day }
    const m = /^(\d+) *\/ *(\d+)$/.exec(a.field('DEED BK/PG'))
    if (m && Number(m[1]) && Number(m[2]) && a.field('DEED YEAR') === day.slice(0, 4))
      out.deed = { book: m[1], page: m[2] }
  }
  // DETAILS
  const b = table(await read('building', 'building.cfm', parcel), load, 'BUILDING INFORMATION')
  const land = table(await read('land', 'land.cfm', parcel), load, 'LAND INFORMATION')
  for (const [page, label] of [
    [b, 'PARCEL ID NO.'],
    [land, 'PARCEL REF NO'],
  ]) {
    if (
      page.field(label) !== id ||
      page.field('PIN') !== pin ||
      page.field('LAND USE DESC') !== use ||
      !clean(page.$('body').text()).includes('ALL VALUES DISPLAYED FOR ' + year + ' ARE SUBJECT TO CHANGE')
    )
      throw Error('Conflicting parcel detail')
  }
  if (b.field('BUILDING LOCATION ADDRESS') !== street || b.field('*** MULTIPLE IMPROVEMENTS') !== '0')
    throw Error('Ambiguous building site')
  const built = Number(b.field('YEAR BUILT'))
  if (!(built >= 1600 && built <= year && Number.isInteger(built))) throw Error('Missing building year')
  property.property_type = 'Building'
  property.property_structure_built_year = built
  property.build_status = 'Improved'
  out.area = amount(b.field('HEATED AREA (S/F)'))
  out.acres = amount(land.field('MAP ACRES'))
  const l = land.row('LAND FULL VALUE (LFV) $', 1).map(amount)
  const v = b.row('* IMPROVEMENT FULL MARKET VALUE $', 1).map(amount)
  const market = amount(a.field('MARKET VALUE $')),
    assessed = amount(a.field('ASSESSED VALUE $'))
  if (l[0] + v[0] !== market || l[2] + v[1] !== assessed) throw Error('Valuation totals disagree')
  out.current = {
    tax_year: year,
    property_land_amount: l[2],
    property_building_amount: v[1],
    property_assessed_value_amount: assessed,
    property_market_value_amount: market,
  }
  // END
  return out
}
export async function fetch({ input, tools, params }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {}).join() !== 'parcel_id' ||
    !valid(input.parcel_id)
  )
    throw Error('Only six-digit parcel_id accepted')
  async function read(name, path, multiValueQueryString) {
    const result = await tools.http.request({ url: base + path, method: 'GET', multiValueQueryString })
    if (result.status !== 200) throw Error('HTTP ' + result.status + ' on ' + name)
    await tools.capture.save(name, result)
    return result.text()
  }
  await collect(input.parcel_id, read, tools.cheerio.load)
}
