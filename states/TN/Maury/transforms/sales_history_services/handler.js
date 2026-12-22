// HNTB TN County Parcel Map, Maury layer 33
const url =
  'https://services.arcgis.com/rD2ylXRs80UroD90/arcgis/rest/services/TN_County_Parcel_Map/FeatureServer/33/query'
const valid = (id) => typeof id === 'string' && /^060(?!000)\d{3}[ A-Z] [ A-Z] \d{5}$/.test(id)
const query = (id) => ({
  where: [`County_Name='Maury_Parcels' AND Parcels_GISLINK='${id}'`],
  outFields: ['*'],
  returnGeometry: ['true'], outSR: ['4326'],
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
    throw invalidSourceRecord;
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
  if (inline && separate && inline[1] !== unit) throw invalidSourceRecord;
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw invalidSourceRecord;
  if (a.property_type === 'condo' && !unit && !inline) throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  const m = /^(.+) ([1-9]\d*[A-Z]?)$/.exec(clean(p.ADDRESS))
  if (!m || /^\d+ /.test(m[1]) || /\b(?:UNIT|STE|APT|SUITE|BLDG|LOT)\b|#/.test(m[1]))
    throw invalidSourceRecord;
  const site = siteOf({ street: m[2] + ' ' + m[1], state: 'TN' })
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
    throw invalidSourceRecord;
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
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const id = /^County_Name='Maury_Parcels' AND Parcels_GISLINK='([^']+)'$/.exec(
    captures[0]?.request?.multiValueQueryString?.where?.[0],
  )?.[1]
  if (!valid(id)) throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function source(name, expected) {
    const req = captures.find((c) => c.name === name)?.request,
      q = req?.multiValueQueryString
    if (
      req?.url !== url ||
      req.method !== 'GET' ||
      req.body != null ||
      !q ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(
        ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
      ) ||
      !input.capture_documents?.[name]
    )
      throw Error('Unexpected assessor evidence')
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return JSON.parse(await readCapture(name))
  }
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request_parcel')
  }
  const data = await source('parcel', query(id))
  const { p, site } = select(data, id)
  await emit('normalized_address', site)
  const property = {
    parcel_identifier: p.GISLINK,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const usage = {
    '00 RESIDENTIAL': 'Residential',
    '08 COMMERCIAL': 'Commercial',
    '11 AGRICULTURAL': 'Agricultural',
    '10 FARM': 'Agricultural',
    '09 INDUSTRIAL': 'Industrial',
  }[clean(p.CLASS)]
  if (usage) property.property_usage_type = usage
  if (p.BLDGS > 0) property.build_status = 'Improved'
  await emit('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: null,
    range: null,
    section: null,
    lot: null,
    block: null,
  })
  await link('property_has_location', 'property', 'location')
  const original_url =
    url +
    '?' +
    Object.entries(query(id))
      .map(
        ([k, v]) =>
          k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
      )
      .join('&')
  await emit('file', {
    original_url,
    name: 'HNTB TN County Parcel Map, Maury layer 33',
  })
  await link('property_has_file', 'property', 'file')

  const sales = transfers(p)
  if (!sales.length) throw noPublishedTransfer;

  if (captures.length !== 1 + sales.filter((s) => s.q).length)
    throw invalidSourceRecord;
  for (const [i, s] of sales.entries()) {
    const key = 'sales_history_' + i
    const sale = { ownership_transfer_date: s.day }
    if (s.q && count(await source('count' + i, s.q)) === 1) sale.purchase_price_amount = s.price
    await emit('sales_history', sale, key)
    if (s.q)
      await link('sales_history_has_source_http_request', key, 'source_http_request_count' + i)

    // In Sales History only the newest sale anchors the group.
    if (i === 0) {
      await link('property_has_sales_history', 'property', key)
      await link('sales_history_has_file', key, 'file')
    }
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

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
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
