// HNTB TN County Parcel Map, Maury layer 33
const url =
  'https://services.arcgis.com/rD2ylXRs80UroD90/arcgis/rest/services/TN_County_Parcel_Map/FeatureServer/33/query'
const valid = (id) => typeof id === 'string' && /^060(?!000)\d{3}[ A-Z] [ A-Z] \d{5}$/.test(id)
const query = (id) => ({
  where: [`County_Name='Maury_Parcels' AND Parcels_GISLINK='${id}'`],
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
    county_name: 'Maury',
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
    throw Error('Expected one Maury parcel')
  const row = data.features[0].attributes
  const num = id.slice(-5, -2) + '.' + id.slice(-2)

  const prefix = 'Assessment_Data_60_'
  const p = Object.fromEntries(
    Object.entries(row)
      .filter(([k]) => k.startsWith(prefix))
      .map(([k, v]) => [k.slice(prefix.length), v]),
  )
  if (
    row.County_Name !== 'Maury_Parcels' ||
    row.Parcels_GISLINK !== id ||
    clean(row.Parcels_GISLINK2) ||
    p.GISLINK !== id ||
    p.PARCEL !== num ||
    clean(p.ID) !== clean(id.slice(3, 10) + ' ' + num) ||
    p.PARCELID !== '060 ' + id.slice(3) + ' 000 2023'
  )
    throw Error('Conflicting Maury map or assessment identifiers')
  const m = /^(.+) ([1-9]\d*[A-Z]?)$/.exec(clean(p.ADDRESS))
  if (!m || /^\d+ /.test(m[1]) || /\b(?:UNIT|STE|APT|SUITE|BLDG|LOT)\b|#/.test(m[1]))
    throw Error('Ambiguous situs')
  const site = siteOf({ street: m[2] + ' ' + m[1], state: 'TN' })
  p.CALC_ACRE = row.Parcels_CALC_ACRE
  return { p, site }
}

function transfers(p) {
  const rows = []

  const book = clean(p.DEED_BOOK),
    page = clean(p.DEED_PAGE)
  if (p.SALEDATE == null && !p.PRICE && !book && !page) return []
  if (!Number.isSafeInteger(p.SALEDATE) || !p.SALEDATE || p.SALEDATE % 86400000)
    throw Error('Invalid transfer date')
  const day = new Date(p.SALEDATE).toISOString().slice(0, 10)
  const price = p.PRICE
  let q
  if (price > 0 && /^[ A-Z0-9-]+$/.test(book) && /^[ A-Z0-9-]+$/.test(page)) {
    const where = `(Assessment_Data_60_DEED_BOOK='${p.DEED_BOOK}' AND Assessment_Data_60_DEED_PAGE='${p.DEED_PAGE}') OR (Assessment_Data_60_SALEDATE=DATE '${day}' AND Assessment_Data_60_PRICE=${price})`
    q = { where: [where], returnCountOnly: ['true'], f: ['json'] }
  }

  if (
    day < '1800-01-01' ||
    ['1899-12-30', '1900-01-01'].includes(day) ||
    Date.parse(day) > Date.now() ||
    (price != null && (!Number.isSafeInteger(price) || price < 0))
  )
    throw Error('Invalid transfer')
  rows.push({ day, book, page, price, q })

  return rows.sort((a, b) => b.day.localeCompare(a.day))
}
function count(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid transfer count')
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
    throw Error('Expected Maury GISLINK parcel_id only')
  async function get(multiValueQueryString) {
    const r = await tools.http.request({ url, method: 'GET', multiValueQueryString })
    if (r.status !== 200) throw Error('Parcel service HTTP ' + r.status)
    return r
  }
  const r = await get(query(id))
  const { p } = select(r.json(), id)
  const sales = transfers(p)
  await tools.capture.save('parcel', r)

  for (const [i, s] of sales.entries()) {
    if (!s.q) continue
    await new Promise((resolve) => setTimeout(resolve, 2000))
    const c = await get(s.q)
    count(c.json())
    await tools.capture.save('count' + i, c)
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
