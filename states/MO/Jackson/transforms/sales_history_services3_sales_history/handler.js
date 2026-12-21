const url =
  'https://services3.arcgis.com/4LOAHoFXfea6Y3Et/arcgis/rest/services/SalesVerification/FeatureServer/0/query'
const where = (id) => "parcel_id='" + id + "'"
function check(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw invalidSourceRecord;
  const seen = new Set()
  return data.features.map((f) => {
    const a = f.attributes
    if (
      !a ||
      a.parcel_id !== id ||
      [a.NewParcel, a.Parcel].some(
        (x) => x && x.trim().replaceAll('-', '') !== id,
      )
    )
      throw invalidSourceRecord;
    if (!a.OBJECTID || seen.has(a.OBJECTID) || !a.Parcel_Address?.trim())
      throw Error('Missing situs or missing/duplicate sale identity')
    seen.add(a.OBJECTID)
    return a
  })
}

const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const suffixes =
  'AVE BLVD ST RD TER PL LN DR CT CIR WAY TRL PKWY EXPY HWY SQ PT PASS LOOP TRFY FWY ROW WALK XING HLS VW CV PK PLZ PATH RUN HTS RDG'
    .split(' ')
    .filter((s) => s !== 'PK')
const direction = /^(N|NE|E|SE|S|SW|W|NW)$/
function address(line, city, state, zip, county = true) {
  const words = clean(line).replaceAll('.', '').split(' ')
  const number = words.shift(),
    pre = direction.test(words[0]) ? words.shift() : null
  let unit = null,
    post = null
  if (
    words.length > 2 &&
    !suffixes.includes(words.at(-1)) &&
    !direction.test(words.at(-1))
  ) {
    unit = words.pop().replace(/^#/, '')
    if (/^(UNIT|APT|STE|SUITE|#)$/.test(words.at(-1))) words.pop()
    if (!/^[A-Z0-9-]*\d[A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))
      throw invalidSourceRecord;
  }
  if (direction.test(words.at(-1))) post = words.pop()
  const suffix = words.pop(),
    street = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffixes.includes(suffix) ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    words.some((w) => direction.test(w)) ||
    !/^[A-Z '-]+$/.test(city) ||
    !/^[A-Z]{2}$/.test(state) ||
    (county && state !== 'MO') ||
    !/^\d{5}(-\d{4})?$/.test(zip) ||
    /^00000/.test(zip) ||
    /\b(UNKNOWN|NONE|TBD|NOT ASSIGNED|NULL|UNASSIGNED|UNNAMED|UNK|VACANT|TEST|NO ADDRESS|ADDRESS PENDING|NA)\b/.test(
      [street, city, unit].join(' '),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: state,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    ...(county ? { county_name: 'Jackson' } : {}),
    country_code: 'US',
  }
}

function writer({ input, writeJson, writeRelationship }, request) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  const evidence = async (title) => {
    await writeJson('source_http_request', request)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.source,
    )
    await emit('file', {
      name: title,
      original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
    })
  }
  return { link, emit, evidence }
}

async function mapPreparedRecord(ctx) {
  const { input, readCapture } = ctx
  const request = input.captures.captures.find(
    (c) => c.name === 'source',
  )?.request
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.parcel_id
  const filter = request?.multiValueQueryString?.where
  if (
    request?.method !== 'GET' ||
    request.url !== url ||
    typeof id !== 'string' ||
    !/^\d{17}$/.test(id) ||
    filter?.length !== 1 ||
    filter[0] !== where(id)
  )
    throw invalidSourceRecord;
  const { link, emit, evidence } = writer(ctx, request)
  const attach = async (type, value, name = type) => {
    await emit(type, value, name)
    await link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      name,
    )
  }

  const rows = check(data, id)
  const addresses = rows.map((a) => {
    const parts = /^([^,]+),\s*([A-Z '-]+?)\s+(\d{5}(?:-\d{4})?)$/.exec(
      clean(a.Parcel_Address),
    )
    if (!parts) throw Error('Incomplete sale address')
    // The layer is maintained by Jackson County, Missouri. City and ZIP come from Parcel_Address.
    return address(parts[1], parts[2], 'MO', parts[3])
  })
  if (new Set(addresses.map((a) => JSON.stringify(a))).size !== 1)
    throw Error('Conflicting sale addresses')
  await evidence('Jackson County Missouri Sales Verification')
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await attach('normalized_address', addresses[0])
  await link('property_has_file', 'property', 'file')
  // SalesVerification is a nonspatial table. The schema requires the location link.
  await attach('location', {
    section: null,
    township: null,
    range: null,
    block: null,
  })
  rows.sort(
    (a, b) =>
      (b.sale_date ?? Date.parse(b.SalesDate)) -
        (a.sale_date ?? Date.parse(a.SalesDate)) || b.OBJECTID - a.OBJECTID,
  )
  for (const [i, a] of rows.entries()) {
    if (a.mult_parcl && !/^(N|NO|0)$/.test(clean(a.mult_parcl)))
      throw Error('Unallocated multi-parcel sale')
    if (
      a.sale_date != null &&
      (!Number.isSafeInteger(a.sale_date) || a.sale_date % 86400000 !== 0)
    )
      throw Error('Invalid sale timestamp')
    const timestamp =
      a.sale_date == null
        ? null
        : new Date(a.sale_date).toISOString().slice(0, 10)
    const date = a.SalesDate || timestamp
    if (
      !date ||
      (timestamp && timestamp !== date) ||
      !/^\d{4}-\d\d-\d\d$/.test(date) ||
      date < '1800-01-01' ||
      date === '1899-12-30' ||
      date === '1900-01-01' ||
      Date.parse(date) > Date.now() ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw invalidSourceRecord;
    const sale = { ownership_transfer_date: date }
    if (a.sale_price != null) {
      if (!Number.isFinite(a.sale_price) || a.sale_price < 0)
        throw Error('Invalid sale price')
      sale.purchase_price_amount = a.sale_price
    }
    const name = 'sales_history_' + i
    // The property relationship is singular. Preserve every row through the common file.
    await emit('sales_history', sale, name)
    if (i === 0) await link('property_has_sales_history', 'property', name)
    await link('sales_history_has_file', name, 'file')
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
