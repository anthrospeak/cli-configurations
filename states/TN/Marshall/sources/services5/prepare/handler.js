// Marshall County's interactive zoning map, Marshall County GDB Parcels.
const url =
  'https://services5.arcgis.com/PCqaN0DanqMk18pL/arcgis/rest/services/Marshall_County_GDB_Parcels/FeatureServer/0/query'
const valid = (id) => typeof id === 'string' && /^059(?!000)\d{3}[ A-Z] [ A-Z] \d{5}$/.test(id)
const query = (id) => ({
  where: [`COUNTY_ID=59 AND GISLINK='${id}'`],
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
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|ALL|VARIOUS|PENDING|NONAME|X+)\b/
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
    county_name: 'Marshall',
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
    throw Error('Expected one Marshall assessor parcel')
  const p = data.features[0].attributes
  const num = id.slice(-5, -2) + '.' + id.slice(-2)
  if (
    !p ||
    p.COUNTY_ID !== 59 ||
    p.CONUM !== '059' ||
    p.GISLINK !== id ||
    p.GISLINK_1 !== id ||
    p.SI !== '000' ||
    clean(p.PI) ||
    // GISLINK2 is a different map reference. The geometry and CAMA fields
    // GISLINK and GISLINK_1 must both match the printed parcel ID.
    p.PARCEL_TYP !== 1 ||
    p.PARCELWP !== num ||
    p.PARCEL !== num ||
    clean(p.CMAP) !== id.slice(3, 7).trim() ||
    clean(p.GP) !== id[8].trim() ||
    ![id.slice(3, 6), clean(p.CMAP)].includes(clean(p.MAP)) ||
    clean(p.ID) !== clean([p.CMAP, p.GP, num].join(' ')) ||
    p.PARCELID !== '059 ' + id.slice(3) + ' 000 ' + p.TAXYR_NUM ||
    p.TAXYR !== 'C' ||
    !Number.isInteger(p.TAXYR_NUM) ||
    p.TAXYR_NUM < 1900 ||
    p.TAXYR_NUM > new Date().getUTCFullYear() + 1
  )
    throw Error('Conflicting parcel or tax roll')
  // The assessor prints street first, then number. ZIP, mailcity and state belong to the owner.
  const m = /^(.+) ([1-9]\d*[A-Z]?)$/.exec(clean(p.ADDRESS))
  if (
    !m ||
    /^\d+ /.test(m[1]) ||
    /\b(?:UNIT|STE|APT|SUITE|BLDG|LOT|#)\b/.test(m[1]) ||
    m[1].includes('#')
  )
    throw Error('Ambiguous assessor address')
  const site = siteOf({ street: m[2] + ' ' + m[1], state: 'TN' })
  const city = /^\d{3} ([A-Z][A-Z '-]+)$/.exec(clean(p.CITY))
  if (city && !invalid.test(city[1])) site.municipality_name = city[1]
  return { p, site }
}

function assessment(p) {
  if (
    ![p.LANDMKTVAL, p.IMPVAL, p.APPRAISAL, p.ASSESSMENT, p.ASMTPCT, p.USEVALUE, p.LANDUSEVAL].every(
      (n) => Number.isFinite(n) && n >= 0,
    ) ||
    p.LANDMKTVAL + p.IMPVAL !== p.APPRAISAL ||
    p.ASMTPCT > 100 ||
    Math.abs(((p.USEVALUE || p.APPRAISAL) * p.ASMTPCT) / 100 - p.ASSESSMENT) > 1
  )
    throw Error('Inconsistent assessment components')
  const value = {
    tax_year: p.TAXYR_NUM,
    property_land_amount: p.LANDMKTVAL,
    property_building_amount: p.IMPVAL,
    property_market_value_amount: p.APPRAISAL,
    property_assessed_value_amount: p.ASSESSMENT,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  if (p.USEVALUE > 0 && /AGRICULTURAL/.test(p.CLASS))
    value.agricultural_valuation_amount = p.USEVALUE
  return value
}

function transfer(p) {
  if (p.SALEDATE == null && !p.PRICE && !clean(p.DEED_BOOK) && !clean(p.DEED_PAGE)) return null
  if (
    !Number.isSafeInteger(p.SALEDATE) ||
    p.SALEDATE % 86400000 !== 0 ||
    p.SALEDATE > Date.now() ||
    p.SALEDATE === 0 ||
    (p.PRICE != null && (!Number.isSafeInteger(p.PRICE) || p.PRICE < 0))
  )
    throw Error('Invalid sale evidence')
  const day = new Date(p.SALEDATE).toISOString().slice(0, 10)
  if (day < '1800-01-01' || ['1899-12-30', '1900-01-01'].includes(day))
    throw Error('Invalid sale date')
  return { ownership_transfer_date: day }
}
// Count matches only, without retrieving any other parcel records. When the
// deed or same-day price repeats, the roll does not establish allocation.
function countQuery(p, sale) {
  if (
    !sale ||
    !(p.PRICE > 0) ||
    !/^[ A-Z0-9-]+$/.test(p.DEED_BOOK) ||
    !/^[ A-Z0-9-]+$/.test(p.DEED_PAGE) ||
    !clean(p.DEED_BOOK) ||
    !clean(p.DEED_PAGE) ||
    /MULTI|BULK|GROUP|PACKAGE/.test(clean(p.NOTE))
  )
    return null
  const where = `COUNTY_ID=59 AND ((DEED_BOOK='${p.DEED_BOOK}' AND DEED_PAGE='${p.DEED_PAGE}') OR (SALEDATE=DATE '${sale.ownership_transfer_date}' AND PRICE=${p.PRICE}))`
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
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(input).length !== 1 ||
    Object.keys(params || {}).length
  )
    throw Error('Only a Marshall GISLINK parcel_id string is accepted')
  async function get(multiValueQueryString) {
    const response = await tools.http.request({ url, method: 'GET', multiValueQueryString })
    if (response.status !== 200) throw Error('Marshall assessor HTTP ' + response.status)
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
