const base = 'https://property.spatialest.com/nc/alamance/'
function card(data, id) {
  const { header, sections } = data.parcel ?? {}
  const detail = sections?.[0]?.[0]
  const history = sections?.[3]?.[0]
  if (
    data.active !== true ||
    data.id !== id ||
    String(header?.parcel_number) !== id ||
    detail?.length !== 1 ||
    String(detail[0].parcel_number) !== id ||
    !/^(?!0{10})\d{10}$/.test(detail[0].map_pin) ||
    detail[0].map_pin !== header.grouping_parcel_num ||
    !header.physical_street_address?.trim() ||
    !Array.isArray(history) ||
    !history.length ||
    history.some((row) => String(row.parcel_number) !== id)
  )
    throw invalidSourceRecord;
  return { header, detail: detail[0], history }
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const suffixes =
  'Rd St Dr Hwy Ln Ct Pl Blvd Cir Ave Way Trl Ter Loop Pkwy Run Path Walk Trce Sq Aly Pt Cv Xing Ext Rdg Park'.split(
    ' ',
  )
const aliases = {
  ROAD: 'Rd',
  STREET: 'St',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  COURT: 'Ct',
  PLACE: 'Pl',
  AVENUE: 'Ave',
  CIRCLE: 'Cir',
  BOULEVARD: 'Blvd',
}
function address(street, city, state = 'NC', zip = '') {
  const line = clean(street)
  const placeholder =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NONE|NULL|VACANT|TBD|NA|N\/A|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNAVAILABLE|MULTIPLE|VARIOUS)\b/
  const secondary = /^(.+) (?:APT |UNIT |STE |SUITE |#)\s*([A-Z0-9-]+)$/.exec(
    line,
  )
  const words = (secondary ? secondary[1] : line).split(' ')
  const number = words.shift()
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = direction.test(words[0]) ? words.shift() : null
  const post = direction.test(words[words.length - 1]) ? words.pop() : null
  const last = words.pop()
  const suffix = aliases[last] || suffixes.find((x) => x.toUpperCase() === last)
  const name = words.join(' ')
  const locality = clean(city)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|PO BOX|BOX)\b/.test(name) ||
    placeholder.test(line) ||
    (secondary && !/^[A-Z0-9][A-Z0-9-]*$/.test(secondary[2])) ||
    (locality &&
      (!/^[A-Z][A-Z '-]*$/.test(locality) || placeholder.test(locality))) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  const plus = zip.replace('-', '').slice(5)
  return {
    country_code: 'US',
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: secondary?.[2] || null,
    city_name: locality || null,
    state_code: state,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
function site(street, cityCode) {
  // A county jurisdiction in City Code Desc is not a situs city.
  const city = clean(cityCode)
  return {
    ...address(
      street,
      /^(ALAMANCE COUNTY|COUNTY OF ALAMANCE)$/.test(city) ? '' : city,
    ),
    county_name: 'Alamance',
  }
}

const captureName = 'card'
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== captureName)
    throw invalidSourceRecord;
  const request = captures[0].request
  if (request.method !== 'GET') throw Error('Unexpected method')
  const data = JSON.parse(await readCapture(captureName))
  let sequence = 0
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + ++sequence, from, to })
  async function put(type, body, key = type) {
    await writeJson(key, body)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  await writeJson('source_http_request', request)
  const id = request.url.slice(base.length + 'api/v1/recordcard/'.length)
  if (
    !/^[1-9]\d{5}$/.test(id) ||
    request.url !== base + 'api/v1/recordcard/' + id ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  const { header, detail, history } = card(data, id)
  const buildings = data.parcel.sections[1][0]
  if (buildings.some((b) => String(b.parent_id) !== id))
    throw invalidSourceRecord;
  const building = buildings.length === 1 ? buildings[0] : null
  const legal = clean(detail.legal_description_1)
  const mobile = detail.description_1 === 'MOBILE HOME REAL'
  const property = {
    parcel_identifier: detail.map_pin,
    property_legal_description_text: legal || null,
    property_type: mobile
      ? 'ManufacturedHome'
      : buildings.length
        ? 'Building'
        : 'LandParcel',
  }
  if (mobile) property.structure_form = 'MobileHome'
  if (detail.description_1 === 'SINGLE FAMILY' || mobile)
    property.property_usage_type = 'Residential'
  if (building && detail.description_1 === 'SINGLE FAMILY')
    property.number_of_units = 1
  if (building?.year_actually_built > 0)
    property.property_structure_built_year = building.year_actually_built
  if (building?.percent_complete === '100%') property.build_status = 'Improved'
  if (!buildings.length && detail.description_1 === 'BUILDERS LOT')
    property.build_status = 'VacantLand'
  const subdivision = /^(.+) SUBD (?:LOT|LT) /.exec(legal)
  if (subdivision) property.subdivision = subdivision[1]
  await put('property', property)
  await put(
    'normalized_address',
    site(header.physical_street_address, header.city_code_desc),
  )
  await link('property_has_address', 'property', 'normalized_address')
  const latitude = Number(data.cty),
    longitude = Number(data.ctx)
  if (!(latitude > 33 && latitude < 37 && longitude < -75 && longitude > -85))
    throw invalidSourceRecord;
  await put('location', {
    latitude,
    longitude,
    lot: /\b(?:LOT|LT) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    township: clean(header.township_code_desc) || null,
    range: null,
    section: null,
    block: null,
  })
  await link('property_has_location', 'property', 'location')
  await put('file', {
    name: 'Alamance property record card ' + id,
    original_url: request.url,
  })
  await link('property_has_file', 'property', 'file')
  const seen = new Set()
  for (const [i, row] of history.entries()) {
    const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(row.date_sold)
    if (!m) throw Error('Missing full sale date')
    const date = m[3] + '-' + m[1] + '-' + m[2]
    if (
      date <= '1900-01-01' ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      row.order_0 !== date + ' 00:00:00' ||
      (i > 0 && row.order_0 > history[i - 1].order_0)
    )
      throw invalidSourceRecord;
    if (
      !Number.isSafeInteger(row.rp_transaction_number) ||
      row.order_1 !== row.rp_transaction_number ||
      seen.has(row.rp_transaction_number)
    )
      throw invalidSourceRecord;
    seen.add(row.rp_transaction_number)
    if (!/^\$(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?$/.test(row.sales_amount))
      throw invalidSourceRecord;
    const amount = Number(row.sales_amount.replace(/[$,]/g, ''))
    const sale = { ownership_transfer_date: date }
    // Zero is also reported for transfers with undisclosed consideration.
    if (amount > 0) sale.purchase_price_amount = amount
    const name = await put('sales_history', sale, 'sales_history_' + (i + 1))
    // The group allows only one direct property and file edge. Every row links to the captured card.
    if (i === 0) {
      await link('property_has_sales_history', 'property', name)
      await link('sales_history_has_file', name, 'file')
    }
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
