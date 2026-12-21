// Austin Peay State University, Robertson Parcels, current assessor record.
const url = 'https://apnsgis4.apsu.edu/arcgis/rest/services/Robertson/RobertsonGIS/MapServer/3/query'
const valid = (id) => typeof id === 'string' && /^074(?!000)\d{3}[ A-Z] [ A-Z] \d{5}$/.test(id)
const query = (id) => ({
  where: [`county_id=74 AND gislink='${id}'`],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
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
    TR: 'Trl',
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
    (!type && !/^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) \d+(?:[ -]?[A-Z])?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw Error('Missing, conflicting or unsupported address')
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
    route_number:
      /^(?:TN |US )?(?:HWY|HIGHWAY|ROUTE) (\d+(?:[ -]?[A-Z])?)$/.exec(name)?.[1] ?? null,
  }
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '')
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)
  const separate = clean(a.unit)
  const unit = marker.exec(separate)?.[1] || separate
  if (inline && separate && inline[1] !== unit) throw Error('Conflicting site units')
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw Error('Ambiguous site unit')
  if (a.property_type === 'condo' && !unit && !inline) throw Error('Condo unit missing')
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

function select(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected one Robertson assessor parcel')
  const p = data.features[0].attributes
  const num = id.slice(-5, -2) + '.' + id.slice(-2)
  if (
    !p ||
    p.county_id !== 74 ||
    p.conum !== '074' ||
    p.gislink !== id ||
    p.gislink_1 !== id ||
    p.si !== '000' ||
    clean(p.pi) ||
    // gislink2 is a secondary key. Require agreement of both primary GISLINKs,
    // the roll ID and its separately published map and parcel components.
    p.parcelwp !== num ||
    p.parcel !== num ||
    clean(p.cmap) !== id.slice(3, 7).trim() ||
    clean(p.gp) !== id[8].trim() ||
    ![id.slice(3, 6), clean(p.cmap)].includes(clean(p.map)) ||
    clean(p.id) !== clean([p.cmap, p.gp, num].join(' ')) ||
    p.parcelid !== '074 ' + id.slice(3) + ' 000 ' + p.taxyr_num ||
    p.taxyr !== 'C' ||
    !Number.isInteger(p.taxyr_num) ||
    p.taxyr_num < 1900 ||
    p.taxyr_num > new Date().getUTCFullYear() + 1
  )
    throw Error('Conflicting parcel or tax roll')
  // The assessor prints street first, then number. ZIP, mailcity and state belong to the owner.
  const m = /^(.+) ([1-9]\d*[A-Z]?)$/.exec(clean(p.address))
  if (
    !m ||
    /^\d+ /.test(m[1]) ||
    /\b(?:UNIT|STE|APT|SUITE|BLDG|LOT|#)\b/.test(m[1]) ||
    m[1].includes('#')
  )
    throw Error('Ambiguous assessor address')
  const site = siteOf({ street: m[2] + ' ' + m[1], state: 'TN' })
  const city = /^\d{3} ([A-Z][A-Z '-]+)$/.exec(clean(p.city))
  if (city && !invalid.test(city[1])) site.municipality_name = city[1]
  return { p, site }
}

function assessment(p) {
  if (
    ![p.landmktval, p.impval, p.appraisal, p.assessment, p.asmtpct, p.usevalue, p.landuseval].every(
      (n) => Number.isFinite(n) && n >= 0,
    ) ||
    p.landmktval + p.impval !== p.appraisal ||
    p.asmtpct > 100 ||
    Math.abs(((p.usevalue || p.appraisal) * p.asmtpct) / 100 - p.assessment) > 1
  )
    throw Error('Inconsistent assessment components')
  const value = {
    tax_year: p.taxyr_num,
    property_land_amount: p.landmktval,
    property_building_amount: p.impval,
    property_market_value_amount: p.appraisal,
    property_assessed_value_amount: p.assessment,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  if (p.usevalue > 0 && /AGRICULTURAL/.test(p.class))
    value.agricultural_valuation_amount = p.usevalue
  return value
}

function transfer(p) {
  if (p.saledate == null && !p.price && !clean(p.deed_book) && !clean(p.deed_page)) return null
  if (
    !Number.isSafeInteger(p.saledate) ||
    p.saledate % 86400000 !== 0 ||
    p.saledate > Date.now() ||
    p.saledate === 0 ||
    (p.price != null && (!Number.isSafeInteger(p.price) || p.price < 0))
  )
    throw Error('Invalid sale evidence')
  const day = new Date(p.saledate).toISOString().slice(0, 10)
  if (day < '1800-01-01' || ['1899-12-30', '1900-01-01'].includes(day))
    throw Error('Invalid sale date')
  return { ownership_transfer_date: day }
}
// Count matches only, without retrieving any other parcel records. When the
// deed or same-day price repeats, the roll does not establish allocation.
function countQuery(p, sale) {
  if (
    !sale ||
    !(p.price > 0) ||
    !/^[ A-Z0-9-]+$/.test(p.deed_book) ||
    !/^[ A-Z0-9-]+$/.test(p.deed_page) ||
    !clean(p.deed_book) ||
    !clean(p.deed_page) ||
    /MULTI|BULK|GROUP|PACKAGE/.test(clean(p.note))
  )
    return null
  const where = `county_id=74 AND ((deed_book='${p.deed_book}' AND deed_page='${p.deed_page}') OR (saledate=DATE '${sale.ownership_transfer_date}' AND price=${p.price}))`
  return { where: [where], returnCountOnly: ['true'], f: ['json'] }
}
function count(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid deed count')
  return data.count
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !valid(id) ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    Object.keys(params || {}).length
  )
    throw Error('Only a Robertson GISLINK parcel_id string is accepted')
  async function get(multiValueQueryString) {
    const response = await tools.http.request({ url, method: 'GET', multiValueQueryString })
    if (response.status !== 200) throw Error('Robertson assessor HTTP ' + response.status)
    return response
  }
  const r = await get(query(id))
  const { p } = select(r.json(), id)
  assessment(p)
  const sale = transfer(p)

  await tools.capture.save('parcel', r)

  const q = countQuery(p, sale)
  if (q) {
    await new Promise((resolve) => setTimeout(resolve, 2000))
    const c = await get(q)
    count(c.json())
    await tools.capture.save('deedcount', c)
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
