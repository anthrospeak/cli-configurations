const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const missing =
  /\b(?:UNKNOWN|UNK|NULL|NONE|NA|TBD|UNASSIGNED|UNNAMED|NOT ASSIGNED|NO ADDRESS|NO NAME|MULTIPLE|VACANT|UNDEFINED|NOT AVAILABLE|NO SITUS|PO BOX|P O BOX|AND|OR|UNADDRESSED|UNAVAILABLE|TBA)\b/
function unitId(value) {
  const unit = clean(value).replace(/^(?:UNIT |APT |SUITE |STE |#)\s*/, '')
  if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || missing.test(unit))
    throw invalidSourceRecord;
  return unit
}
function address(raw) {
  const line = clean(raw)
  if (typeof raw !== 'string' || missing.test(line) || /[\r\n]/.test(raw))
    throw Error('Missing or ambiguous property address')
  const unit = / (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift(),
    dir = /^(N|S|W|E|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    last === 'TR'
      ? 'Trl'
      : 'St Rd Ave Dr Ln Cir Ct Blvd Trl Hwy Way Pl Ter Path Loop Pkwy Ext Run Aly Cv Pt Bnd Sq'
          .split(' ')
          .find((s) => s.toUpperCase() === last)
  const name = words.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z][A-Z0-9 '-]*$/.test(name) ||
    (/\b(?:UNIT|APT|SUITE|STE|BOX|LOT|BLDG|\d+)\b/.test(name) && !/^NC \d+$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Stanly',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit ? unitId(unit[1]) : null,
    route_number: null,
  }
}
function iso(value) {
  if (
    !Number.isSafeInteger(value) ||
    value === 0 ||
    value === 18991230 ||
    value === 19000101 ||
    value <= Date.UTC(1900, 0, 1, 23) ||
    value >= Date.UTC(2100, 0, 1)
  )
    return null
  return new Date(value).toISOString().slice(0, 10)
}
const endpoint = 'https://www2.stanlycountync.gov/gisphotoviewer/propertyCard.ashx'
const valid = /^[1-9]\d{0,8}$/
async function load(id, read) {
  // This publisher emits one fixed-width, uncompressed PDF text stream per card.
  // Reject other formats and multi-card properties rather than guessing row positions.
  const data = await read('record', { pin: [id] })
  const pages = Array.from(data.matchAll(/^stream\r?\n([\s\S]*?)\r?\nendstream/gm), (s) =>
    Array.from(s[1].matchAll(/^\((.*)\) '\r?$/gm), (m) => m[1].replace(/\\([()\\])/g, '$1')),
  )
  if (
    !data.startsWith('%PDF-') ||
    !data.includes('%%EOF') ||
    data.match(/\/Type\s*\/Page\b/g)?.length !== pages.length ||
    ![1, 2].includes(pages.length)
  )
    throw Error('Expected a single card with optional land use schedule')
  const rows = pages.at(-1),
    schedule = pages.length === 2 ? pages[0] : null
  if (
    schedule &&
    (schedule.length !== 17 ||
      !schedule[8].includes('USE-CLASS') ||
      [1, 2, 3, 4, 5, 6].some((i) => schedule[i] !== rows[i]))
  )
    throw invalidSourceRecord;
  const valuation = rows.length - 7
  if (
    ![65, 66].includes(valuation) ||
    !rows[1].includes('|PROPERTY DESCRIPTION') ||
    !rows[1].includes('|MAP NUMBER') ||
    !rows[1].endsWith('CARD NO') ||
    !rows[valuation].includes('VALUATION|') ||
    !rows[valuation].includes('SALE|')
  )
    throw invalidSourceRecord;
  const col = (i, k) => clean(rows[i].split('|')[k])
  const header = /^\+OWNERSHIP\s+\d+\s+(\d{4})\s+\d{1,2}\/\d{1,2}\/\d{4}/.exec(rows[1])
  const map = /^([1-9]\d{11}) 1$/.exec(col(2, 3))
  const number = /^RECORD NUMBER: (\d+)$/.exec(col(3, 3))?.[1]
  if (!map || number !== id || !header || +header[1] < 1901 || +header[1] >= 2100)
    throw invalidSourceRecord;
  const street = col(6, 1),
    site = address(street)
  const vacant = /^ VACANT\s+AYB\s+EYB\s*\|/.test(rows[40])
  const expected = vacant ? 'VAC ' + street.replace(/^\S+ /, '') : 'HSE ' + street
  if (col(2, 1) !== expected || !col(6, 0).startsWith('DEED:'))
    throw invalidSourceRecord;
  const dwelling = /^ DWELLING\s+.*?AYB (\d{4}) EYB\s*(\d{4})?\s*\|/.exec(rows[40])
  const cost =
    /HSF:\s+(\d+)\.00\s+%COMP:\s+100\s+RPCN:\s+\d+\s+[\d.]+\s+(\d+)\s+-.*=\s+(\d+)\s*$/.exec(
      rows.find((v) => v.includes('HSF:')) || '',
    )
  if (
    !vacant &&
    (!dwelling ||
      !cost ||
      +dwelling[1] < 1600 ||
      +dwelling[1] > +header[1] ||
      +dwelling[2] > +header[1])
  )
    throw Error('Unsupported dwelling or cost line')
  const legal = [2, 3, 4, 5]
    .map((i) => col(i, 1))
    .filter(Boolean)
    .join(' ')
  const property = vacant
    ? {
        parcel_identifier: number,
        property_legal_description_text: legal,
        property_type: 'LandParcel',
      }
    : {
        parcel_identifier: number,
        property_legal_description_text: legal,
        property_type: 'Building',
        build_status: 'Improved',
        property_usage_type: 'Residential',
        property_structure_built_year: +dwelling[1],
        area_under_air: cost[1],
      }
  if (dwelling?.[2]) property.property_effective_built_year = +dwelling[2]
  const zone = /^([A-Z0-9-]+) \d{4}$/.exec(col(10, 4))
  if (zone) property.zoning = zone[1]
  const location = {
    township: col(2, 2) || null,
    lot: /^L(?:OT|TS?)\s*([\d/]+)\b/.exec(col(3, 1))?.[1] || null,
    block: /\bBLK (\w+)/.exec(col(3, 1))?.[1] || null,
    range: null,
    section: null,
  }
  const amounts = ['LAND', 'OTHERFEAT', 'STRUCTURE', 'TOTAL'].map((name, i) => {
    const value = col(valuation + 2 + i, 3)
    if (
      i === 1 &&
      col(valuation + 3, 0) === 'OTHERFEAT' &&
      !value &&
      rows[33].trim().endsWith('OTHER VALUE:')
    )
      return 0
    if (i === 2 && vacant && col(valuation + 4, 0) === 'STRUCTURE' && !value) return 0
    if (col(valuation + 2 + i, 0) !== name || !/^\d+$/.test(value))
      throw Error('Invalid current appraisal value')
    return Number(value)
  })
  const [land, other, building, total] = amounts
  if (
    land + other + building !== total ||
    (vacant ? building !== 0 : +cost[3] !== building) ||
    !total ||
    !rows[21].endsWith(' ' + land) ||
    (other > 0 && !rows[33].endsWith(' ' + other)) ||
    !rows[valuation].endsWith(' ' + total) ||
    !rows[valuation + 6].includes('APPRAISED-VALUE:') ||
    !rows[valuation + 6].endsWith(' ' + total)
  )
    throw invalidSourceRecord;
  const tax = {
    tax_year: +header[1],
    property_land_amount: land,
    property_building_amount: building + other,
    property_market_value_amount: total,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  if (!vacant) {
    tax.building_depreciated_value_amount = building
    tax.building_replacement_cost_amount = +cost[2]
  }
  if (schedule) {
    const amounts = schedule.slice(13, 17).map((x) => Number(x.split(':')[1]))
    const [value, use, , deferred] = amounts
    if (
      !schedule[14].includes('LAND USE VALUE:') ||
      !schedule[16].includes('DEFERRED VALUE:') ||
      value !== land ||
      use + deferred !== land ||
      use <= 0
    )
      throw Error('Invalid use valuation')
    tax.agricultural_valuation_amount = use
  }
  const result = {
    site,
    property,
    location,
    tax,
    owners: [col(2, 0), col(3, 0)],
    acres: Number(/(\d+\.\d+) ACRES/.exec(clean(rows[8]))?.[1]),
    rows,
  }
  // The sale column has its own book/page, independent of the current ownership deed.
  const stamp = col(valuation + 3, 6),
    ref = /^(\d+)\s*-\s*(\d+)$/.exec(col(valuation + 4, 6))
  if (stamp && stamp !== '00000000') {
    const date = stamp.replace(/^(\d\d)(\d\d)(\d{4})$/, '$3-$1-$2')
    if (
      !/^\d{4}-\d\d-\d\d$/.test(date) ||
      iso(Date.parse(date)) !== date ||
      +date.slice(0, 4) > tax.tax_year
    )
      throw invalidSourceRecord;
    result.sale = { ownership_transfer_date: date }
    if (ref && Number(ref[1]) && Number(ref[2])) result.deed = { book: ref[1], page: ref[2] }
    // A single card cannot establish whether the consideration covers multiple parcels.
  }
  if (!result.sale) throw invalidSourceRecord;
  result.sales = [{ sale: result.sale }]
  return result
}
async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures
  const q = caps.find((c) => c.name === 'record')?.request.multiValueQueryString
  const id = q?.pin?.[0]
  if (
    !id ||
    !valid.test(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const used = new Set()
  const record = await load(id, async (name, expected) => {
    const req = caps.find((c) => c.name === name)?.request
    const actual = req?.multiValueQueryString
    if (
      used.has(name) ||
      req?.method !== 'GET' ||
      req.url !== endpoint ||
      Object.keys(actual || {}).length !== Object.keys(expected).length ||
      Object.keys(expected).some((k) => JSON.stringify(expected[k]) !== JSON.stringify(actual[k]))
    )
      throw Error('Unexpected capture ' + name)
    used.add(name)
    await writeJson('source_http_request_' + name, req)
    return readCaptureBytes(name).toString()
  })
  if (used.size !== caps.length) throw Error('Extra captures')
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++seq, from, to })
  const cite = (type, key, source) =>
    link(type + '_has_source_http_request', key, 'source_http_request_' + source)
  async function put(type, data, key = type) {
    await writeJson(key, data)
    await cite(type, key, 'record')
    return key
  }
  const { site, property, location } = record
  await put('property', property)
  await put('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  if (location) {
    await put('location', location)
    await link('property_has_location', 'property', 'location')
  }
  await put('file', {
    name: 'Stanly County property record card' + ' ' + id,
    original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  // Sales History has one direct relationship. Keep every older sale with its own source link.
  for (const [i, { sale, proof }] of record.sales.entries()) {
    const key = await put('sales_history', sale, 'sales_history_' + (i + 1))
    if (proof) await cite('sales_history', key, proof)
    if (!i) await link('sales_history_has_file', key, 'file')
    if (!i) await link('property_has_sales_history', 'property', key)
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
