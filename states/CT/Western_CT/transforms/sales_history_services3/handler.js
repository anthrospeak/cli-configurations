const clean = (v) => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const missing =
  /\b(?:ADDRESS|UNASSIGNED|UNNAMED|UNK|UNKNOWN|UNAVAILABLE|UNDEFINED|UNDETERMINED|NO NAME|NO SITUS|NO STREET|PENDING|NOT ASSIGNED|NOT AVAILABLE|MULTIPLE|VARIOUS|VACANT|NONE|NULL|REDACTED|SUPPRESSED|TBD|TBA|TEST|N\/?A|P ?O BOX|X+)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes =
  'Aly Ave Bch Blvd Brk Cir Cmn Ct Cv Dr Ext Grn Hbr Hl Hts Hwy Ln Loop Mall Mdw Mews Park Path Pkwy Pl Plz Pt Rd Rdg Row Run Sq St Ter Tpke Trl Walk Way Xing'.split(
    ' ',
  )
function site(line, municipality, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9' -]+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    missing.test(line) ||
    /^9{4,}$/.test(m[1]) ||
    (m[3] && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(m[3]))
  )
    throw Error('Invalid situs or unit')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const last = parts.pop()
  const suffix =
    {
      ROAD: 'Rd',
      AVENUE: 'Ave',
      DRIVE: 'Dr',
      STREET: 'St',
      LANE: 'Ln',
      TERRACE: 'Ter',
      CIRCLE: 'Cir',
      COURT: 'Ct',
      BOULEVARD: 'Blvd',
      PLACE: 'Pl',
      TRAIL: 'Trl',
      HILL: 'Hl',
      HIGHWAY: 'Hwy',
      PARKWAY: 'Pkwy',
    }[last] || suffixes.find((s) => s.toUpperCase() === last)
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (
    !suffix ||
    !/[A-Z]/.test(parts.join('')) ||
    parts.some(
      (x) =>
        direction.test(x) || /^(UNIT|APT|STE|SUITE|BLDG|LOT|FL|RM)$/.test(x),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: city,
    municipality_name: municipality,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    state_code: 'CT',
    country_code: 'US',
    county_name: 'Western Connecticut Planning Region',
  }
}
function day(value) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: 0:00| 12:00:00 AM)?$/.exec(value)
  if (!m) throw Error('Unsupported transfer date')
  const date = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (
    date <= '1900-01-01' ||
    date === '1970-01-01' ||
    date > '2026-12-31' ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw invalidSourceRecord;
  return date
}
// CT GIS Office 2025 integrated parcel/CAMA. The layer's FIPS is a
// legacy block group. Use WestCOG and the Census 09190 subdivision codes.
const towns = {
  '04720': 'Bethel',
  '08210': 'Bridgewater',
  '08980': 'Brookfield',
  18500: 'Danbury',
  18850: 'Darien',
  33620: 'Greenwich',
  50580: 'New Canaan',
  50860: 'New Fairfield',
  52630: 'New Milford',
  52980: 'Newtown',
  56060: 'Norwalk',
  63480: 'Redding',
  63970: 'Ridgefield',
  68310: 'Sherman',
  73070: 'Stamford',
  83430: 'Weston',
  83500: 'Westport',
  86370: 'Wilton',
}
const url =
  'https://services3.arcgis.com/3FL1kr7L4LvwA2Kb/arcgis/rest/services/Connecticut_CAMA_and_Parcel_Layer_2025/FeatureServer/0/query'
const valid = (id) =>
  typeof id === 'string' &&
  /^\d{5}-[A-Za-z0-9][A-Za-z0-9 ./_:-]{0,109}$/.test(id) &&
  id.trim() === id &&
  Object.hasOwn(towns, id.slice(0, 5))
const query = (id) => ({
  where: ["CAMA_Link='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
function identify(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  if (
    !Number.isSafeInteger(r.OBJECTID) ||
    r.COG !== 'Western CT' ||
    r.Town_Name !== towns[id.slice(0, 5)] ||
    r.Collection_year !== '2025' ||
    r.CAMA_Link !== id ||
    r.link_1 !== id ||
    r.Link !== id.slice(6) ||
    !clean(r.Parcel_ID) ||
    missing.test(clean(r.Parcel_ID)) ||
    /^0+$/.test(clean(r.Parcel_ID))
  )
    throw invalidSourceRecord;
  const line = clean(r.Location),
    city = clean(r.Property_City),
    zip = clean(r.Property_Zip)
  if (
    !line ||
    (clean(r.Location_1) && clean(r.Location_1) !== line) ||
    clean(r.Full_Address) !== [line, city, zip, 'CT'].join(', ') ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    missing.test(city) ||
    !/^06[789]\d\d(?:-\d{4})?$/.test(zip)
  )
    throw Error('Missing or conflicting property location')
  if (r.Town_Name === 'Bethel' && r.Parcel_ID !== r.Link)
    throw Error('Conflicting Bethel parcel key')
  const address = site(line, clean(r.Town_Name), city, zip)
  if (
    !address.unit_identifier &&
    (clean(r.Unit_Type) || /CONDO|UNIT/.test(clean(r.State_Use_Description)))
  )
    throw invalidSourceRecord;
  const sales = []
  for (const prefix of ['', 'Prior_']) {
    const raw = r[prefix + 'Sale_Date'],
      price = r[prefix + 'Sale_Price'],
      ref = prefix ? clean(r.Prior_Book_Page) : ''
    if (!raw && !price && !ref) continue
    // Bethel's D-Mon-YY values do not establish a century. Keep
    // independently supported consideration, leaving the date unknown.
    const short =
      r.Town_Name === 'Bethel' &&
      /^(?:[1-9]|[12]\d|3[01])-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d\d$/.test(
        raw,
      )
    const date = short ? null : day(raw)
    if (short && (!price || prefix || r.Prior_Sale_Date))
      throw invalidSourceRecord;
    if (
      (price != null && (!Number.isSafeInteger(price) || price < 0)) ||
      date > '2025-12-31' ||
      (sales.length && sales[0].date <= date)
    )
      throw invalidSourceRecord;
    sales.push({ date, raw, price, ref })
  }
  return { r, address, sales }
}
// Count matching records in both sale positions in this town. Request
// only a count, never other parcels. A shared consideration is unallocated.
function allocation(r, sales) {
  const terms = []
  for (const { price, raw, ref } of sales) {
    if (!price) continue
    for (const p of ['', 'Prior_'])
      terms.push(
        '(' +
          p +
          "Sale_Date='" +
          raw +
          "' AND " +
          p +
          'Sale_Price=' +
          price +
          ')',
      )
    if (/^\d+\/\d+$/.test(ref)) terms.push("Prior_Book_Page='" + ref + "'")
  }
  return terms.length
    ? {
        where: [
          "Town_Name='" + r.Town_Name + "' AND (" + terms.join(' OR ') + ')',
        ],
        returnCountOnly: ['true'],
        f: ['json'],
      }
    : null
}
function unique(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid sale count')
  return data.count === 1
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  async function source(c) {
    const key = 'source_http_request_' + c.name
    await writeJson(key, c.request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[c.name],
    )
    return key
  }
  async function emit(type, obj, relation = type, key = type, src = primary) {
    await writeJson(key, obj)
    await link(type + '_has_source_http_request', key, src)
    if (relation) await link('property_has_' + relation, 'property', key)
    return key
  }

  const caps = input.captures.captures
  const id = caps[0]?.request?.multiValueQueryString?.where?.[0]?.match(
    /^CAMA_Link='([^']+)'$/,
  )?.[1]
  if (
    !valid(id) ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  async function read(i, name, q) {
    const c = caps[i],
      req = c?.request,
      args = req?.multiValueQueryString
    if (
      c?.name !== name ||
      c.type !== 'json' ||
      c.path !== 'captures/' + name + '.json' ||
      req?.url !== url ||
      req.method !== 'GET' ||
      Object.keys(req).length !== 3 ||
      !args ||
      Object.keys(args).length !== Object.keys(q).length ||
      Object.keys(q).some(
        (k) =>
          !Array.isArray(args[k]) ||
          args[k].length !== 1 ||
          args[k][0] !== q[k][0],
      )
    )
      throw invalidSourceRecord;
    return JSON.parse(await readCapture(name))
  }
  const data = await read(0, 'parcel', query(id))
  const { r, address, sales } = identify(data, id)
  if (!sales.length) throw noPublishedTransfer;
  const q = allocation(r, sales)
  if (caps.length !== (q ? 2 : 1)) throw Error('Unexpected capture count')
  const single = q && unique(await read(1, 'allocation', q))
  const primary = await source(caps[0])
  const check = q && (await source(caps[1]))
  const prop = {
    parcel_identifier: r.CAMA_Link,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (clean(r.Zone) && !missing.test(clean(r.Zone))) prop.zoning = clean(r.Zone)
  if (
    r.Living_Area > 0 &&
    r.Number_of_Bedroom > 0 &&
    r.Number_of_Baths > 0 &&
    !clean(r.State_Use_Description)
  )
    prop.property_usage_type = 'Residential'
  if (clean(r.State_Use_Description) === 'SINGLE FAMILY') {
    prop.property_usage_type = 'Residential'
    prop.number_of_units = 1
  }
  for (const [key, value] of [
    ['property_structure_built_year', r.AYB],
    ['property_effective_built_year', r.EYB],
  ]) {
    if (value == null || value === 0) continue
    if (!Number.isSafeInteger(value) || value < 1600 || value > 2025)
      throw Error('Invalid build year')
    prop[key] = value
  }
  if (r.Living_Area > 0) {
    if (!Number.isSafeInteger(r.Living_Area)) throw Error('Invalid living area')
    prop.livable_floor_area = String(r.Living_Area)
    if (r.AYB) prop.build_status = 'Improved'
  }
  await emit('property', prop, null)
  await emit('normalized_address', address, 'address')
  const original_url =
    url +
    '?' +
    Object.entries(query(id))
      .map(
        ([k, [v]]) =>
          k +
          '=' +
          encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'),
      )
      .join('&')
  if (
    input.captures.sourceUrl !==
    original_url.replace(/%20/g, '+').replace(/%2A/g, '*')
  )
    throw invalidSourceRecord;
  await emit('file', { name: 'CT GISO 2025 ' + id + '.json', original_url })
  await emit('location', {
    block: null,
    lot: null,
    section: null,
    township: null,
    range: null,
  })

  for (const [i, s] of sales.entries()) {
    const row = { ownership_transfer_date: s.date }
    if (
      single &&
      s.price > 0 &&
      !/MULTI[- ]?(?:PARCEL|LOT)|BULK|PACKAGE|VARIOUS|MULTIPLE (?:PARCELS|LOTS)/.test(
        [r.Parcel_Type, r.Editor_Comment, r.State_Use_Description, s.ref]
          .map(clean)
          .join(' '),
      )
    )
      row.purchase_price_amount = s.price
    if (!s.date && !row.purchase_price_amount)
      throw invalidSourceRecord;
    const key = await emit(
      'sales_history',
      row,
      i ? null : 'sales_history',
      'sales_history_' + (i + 1),
    )
    if (s.price > 0)
      await link('sales_history_has_source_http_request', key, check)
    if (!i) await link('sales_history_has_file', key, 'file')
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
