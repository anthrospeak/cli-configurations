const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{8}[A-Z0-9]{0,4}$/
const missing =
  /\b(?:UNK|UNKNOWN|UNASSIGNED|UNNAMED|VACANT|TBD|NONE|NULL|NA|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|UNAVAILABLE)\b/
const suffixes =
  'Rd St Ave Blvd Cir Dr Pkwy Ln Way Pl Ter Ct Pt Trl Loop Trce Run Path Aly Cv Xing Sq Ext Hts Rdg Bnd Row Grv Mnr Crk Gln Walk Pike Park Hwy'.split(
    ' ',
  )
function street(raw, city = null, zip = null) {
  const line = clean(raw).replace(/\./g, '')
  const match =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      line,
    )
  if (
    !match ||
    missing.test(line) ||
    (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || missing.test(city))) ||
    (zip !== null && !/^(?!00000|99999)\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw Error('Missing or invalid physical address')
  const parts = match[2].split(' ')
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.length > 1 && suffixes.find((x) => x.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|AND|OR|PO BOX)\b/.test(name) ||
    (!suffix && !/^(?:(?:US|NC) )?HWY \d+[A-Z]?$/.test(name)) ||
    (suffix && /\b\d+\b/.test(name) && !/^((?:US|NC) )?HWY \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    county_name: 'Union',
    state_code: 'NC',
    street_number: match[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: match[3] || null,
    route_number: null,
    city_name: city,
    postal_code: zip?.slice(0, 5) ?? null,
    plus_four_postal_code: zip?.split('-')[1] ?? null,
  }
}

const endpoint =
  'https://atlas.unioncountync.gov/server/rest/services/OperationalLayers/MapServer/215/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (!parcelPattern.test(id) || p?.PID !== id || p.ACCTNO !== id)
    throw invalidSourceRecord;
  // CURR_* and JAN1_* describe owner addresses. Only PHYSSTRADD is situs.
  return { p, address: street(p.PHYSSTRADD) }
}

function context({ input, writeJson, writeRelationship }) {
  const list = input.captures.captures
  if (list?.length !== 1 || list[0].name !== 'parcel' || list[0].request.method !== 'GET')
    throw invalidSourceRecord;
  const request = list[0].request
  function verify(id) {
    if (
      !parcelPattern.test(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
        (x) => x != null && x !== id,
      )
    )
      throw invalidSourceRecord;
  }
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function put(type, data, name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  async function property(data, address, fileName) {
    await writeJson('source_http_request', request)
    const route = /^(?:(?:US|NC) )?HWY (\d+[A-Z]?)$/.exec(address.street_name)
    if (route) address.route_number = route[1]
    await put('normalized_address', address)
    await put('property', data)
    await link('property_has_address', 'property', 'normalized_address')
    const legal = data.property_legal_description_text || ''
    await put('location', {
      township: null,
      range: null,
      section: null,
      block: /\b(?:BLK|BLOCK) ([A-Z0-9-]+)/.exec(legal)?.[1] ?? null,
      lot: /(?:^#|\bLOT )([A-Z0-9-]+)/.exec(legal)?.[1] ?? null,
    })
    await link('property_has_location', 'property', 'location')
    if (fileName) {
      await put('file', {
        name: fileName,
        original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
      })
      await link('property_has_file', 'property', 'file')
    }
  }
  return { request, verify, link, put, property }
}

function transfers(p) {
  const results = []
  for (const i of [1, 2, 3]) {
    const get = (k) => p['s' + i + '_' + k]
    const [y, m, d, stamp, price, type, book, page] = [
      'SALE_YEAR',
      'SALE_MTH',
      'SALE_DAY',
      'SALEDATE',
      'SALESAMT',
      'DEEDTYPE',
      'DEED_BOOK',
      'DEED_PAGE',
    ].map(get)
    if (!y && !m && !d && !stamp && !price && !clean(book) && !clean(page) && !clean(type)) continue
    if ([y, m, d].some((v) => !Number.isInteger(v)) || !Number.isInteger(stamp))
      throw Error('Incomplete sale date')
    const date = [y, String(m).padStart(2, '0'), String(d).padStart(2, '0')].join('-')
    const ms = Date.UTC(y, m - 1, d)
    // The first sale timestamp uses next midnight UTC for the local calendar day.
    // Earlier slots use same-day UTC. Keep the explicit sale calendar fields.
    if (
      new Date(ms).toISOString().slice(0, 10) !== date ||
      (stamp !== ms && !(i === 1 && stamp === ms + 86400000))
    )
      throw invalidSourceRecord;
    if (date <= '1900-01-01' || /^(?:DEATH|PLAT|DT|DOT)$/.test(clean(type))) continue
    const sale = { ownership_transfer_date: date }
    if (price != null && (!Number.isFinite(price) || price < 0)) throw invalidSourceRecord;
    if (price > 0) sale.purchase_price_amount = price
    const deed = {}
    if (clean(book)) deed.book = clean(book)
    if (clean(page)) deed.page = clean(page)
    const deedType = { WD: 'Warranty Deed', QCD: 'Quitclaim Deed', SWD: 'Special Warranty Deed' }[
      clean(type)
    ]
    if (deedType) deed.deed_type = deedType
    if (book && page && results.some((t) => t.deed.book === deed.book && t.deed.page === deed.page))
      throw invalidSourceRecord;
    if (
      results.some(
        (t) =>
          t.sale.ownership_transfer_date === date &&
          JSON.stringify(t.deed) === JSON.stringify(deed),
      )
    )
      throw invalidSourceRecord;
    results.push({ sale, deed, grantors: [get('grantor'), get('grantor2')] })
  }
  return results.sort((a, b) =>
    b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date),
  )
}
async function atlas(helpers, fileName) {
  const ctx = context(helpers)
  const { request, verify, property } = ctx
  const q = request.multiValueQueryString
  const id = /^PID='([A-Z0-9]+)'$/.exec(q?.where?.[0])?.[1]
  if (request.url !== endpoint || q?.where?.length !== 1 || q?.outFields?.[0] !== '*' || !id)
    throw invalidSourceRecord;
  verify(id)
  const data = JSON.parse(await helpers.readCapture('parcel'))
  const { p, address } = parcel(data, id)
  const manufactured = clean(p.STRUCTTYPE) === 'MANUFACTURED HOUSING'
  const value = {
    parcel_identifier: id,
    property_legal_description_text: clean(p.LEGDESC_1) || null,
    property_type: manufactured
      ? 'ManufacturedHome'
      : p.YEARBLT > 0 || clean(p.STRUCTTYPE)
        ? 'Building'
        : 'LandParcel',
  }
  if (manufactured)
    value.structure_form = /DOUBLE WIDE/i.test(p.STRUCTSTYLE)
      ? 'ManufacturedHousingMultiWide'
      : /SINGLE WIDE/i.test(p.STRUCTSTYLE)
        ? 'ManufacturedHousingSingleWide'
        : 'ManufacturedHousing'
  if (p.YEARBLT >= 1600 && p.YEARBLT <= p.parcel_year && p.MULSTR === 'NO')
    value.property_structure_built_year = p.YEARBLT
  if (value.property_type !== 'LandParcel') value.build_status = 'Improved'
  const use = { RES: 'Residential', FARM: 'Agricultural', COM: 'Commercial', IND: 'Industrial' }[
    clean(p.property_use)
  ]
  if (use) value.property_usage_type = use
  if (clean(p.subdivision)) value.subdivision = clean(p.subdivision)
  await property(value, address, fileName)
  return { ...ctx, p, data, rows: transfers(p) }
}

async function mapPreparedRecord(helpers) {
  const { put, link, rows } = await atlas(helpers, 'Union County Atlas parcel transfers')
  if (!rows.length) throw invalidSourceRecord;
  for (const [i, { sale }] of rows.entries()) {
    const name = await put('sales_history', sale, 'sales_history_' + i)
    // Sales History permits one primary property and file edge.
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
