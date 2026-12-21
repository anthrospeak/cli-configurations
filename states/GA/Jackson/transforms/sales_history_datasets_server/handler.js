const url = 'https://datasets-server.huggingface.co/filter'
// RealEstateDataset.com, CC BY-NC 4.0. See https://realestatedataset.com/license
// The public mirror indexes part of the national snapshot. A hit gives one
// lagged last sale. A miss is not evidence that no sale occurred.
const dataset = 'realestatedataset/us-property-records'
const valid = (id) =>
  typeof id === 'string' &&
  /^\d{3}[A-Z0-9]{0,2}[A-Z]?\d{3}[A-Z0-9]{0,4}$/.test(id) &&
  /[1-9]/.test(id)
const query = (id) => ({
  dataset: [dataset],
  config: ['default'],
  split: ['train'],
  where: ['"county_fips"=\'13157\' AND "parcel_apn"=\'' + id + "'"],
  length: ['2'],
})
// Check the same index for other parcels with this reported date and amount.
// A repeated amount cannot be attributed to this parcel without allocation evidence.
function considerationQuery(a) {
  return {
    ...query(a.parcel_apn),
    where: [
      `"county_fips"='13157' AND "last_sold_date"='${a.last_sold_date}' AND "last_sold_price"=${a.last_sold_price}`,
    ],
  }
}
function singleConsideration(result, a) {
  if (
    result.error ||
    !Number.isSafeInteger(result.num_rows_total) ||
    result.num_rows_total < 1 ||
    !Array.isArray(result.rows) ||
    result.rows.length !== Math.min(2, result.num_rows_total) ||
    result.rows.some(
      ({ row, truncated_cells }) =>
        truncated_cells?.length !== 0 ||
        row?.county_fips !== '13157' ||
        !row.parcel_apn ||
        row.last_sold_price !== a.last_sold_price ||
        row.last_sold_date !== a.last_sold_date,
    )
  )
    throw invalidSourceRecord;
  if (result.num_rows_total !== 1) return false
  const hit = result.rows[0].row
  if (JSON.stringify(hit) !== JSON.stringify(a))
    throw Error('Price lookup returned a different parcel')
  return true
}
// A repeated coordinate may be an area centroid. Use it only if the mirror
// ties the point exclusively to the same street and unit. Never copy fields
// from another record.
function pointQuery(a) {
  if (!Number.isFinite(a.lat) || !Number.isFinite(a.lng)) throw Error('Invalid sale coordinates')
  return {
    ...query(a.parcel_apn),
    length: ['4'],
    where: [`"county_fips"='13157' AND "lat"=${a.lat} AND "lng"=${a.lng}`],
  }
}
function isSitePoint(data, a) {
  if (
    data.error ||
    !Number.isSafeInteger(data.num_rows_total) ||
    data.num_rows_total < 1 ||
    data.rows?.length !== Math.min(4, data.num_rows_total) ||
    data.rows.some(
      ({ row, truncated_cells }) =>
        truncated_cells?.length !== 0 ||
        row?.county_fips !== a.county_fips ||
        row.lat !== a.lat ||
        row.lng !== a.lng,
    )
  )
    throw invalidSourceRecord;
  if (data.num_rows_total > data.rows.length) return false
  if (!data.rows.some(({ row }) => row.id === a.id && row.parcel_apn === a.parcel_apn))
    throw invalidSourceRecord;
  const key = (r) =>
    [r.street, r.unit, r.city, r.state, r.zip]
      .map((v) =>
        String(v ?? '')
          .toUpperCase()
          .trim()
          .replace(/\bROAD\b/g, 'RD')
          .replace(/\bDRIVE\b/g, 'DR'),
      )
      .join('|')
  return data.rows.every(({ row }) => key(row) === key(a))
}
function supportedPlace(city, zip) {
  const codes = {
    ATHENS: ['30607', '30601'],
    JEFFERSON: ['30549'],
    ARCADE: ['30549'],
    COMMERCE: ['30529', '30530'],
    HOSCHTON: ['30548'],
    BRASELTON: ['30517'],
    PENDERGRASS: ['30567'],
    NICHOLSON: ['30565'],
    MAYSVILLE: ['30558'],
    TALMO: ['30575'],
    BOGART: ['30622'],
    GILLSVILLE: ['30543'],
    STATHAM: ['30666'],
    WINDER: ['30680'],
  }
  const place = city.trim().toUpperCase()
  return Object.hasOwn(codes, place) && codes[place].includes(zip)
}
function select(data, id) {
  const result = data.rows?.[0],
    a = result?.row
  if (
    !valid(id) ||
    data.error ||
    (data.dataset != null && data.dataset !== dataset) ||
    (data.config != null && data.config !== 'default') ||
    (data.split != null && data.split !== 'train') ||
    data.num_rows_total !== 1 ||
    data.rows?.length !== 1 ||
    result.truncated_cells?.length !== 0 ||
    !/^stp_[A-Za-z0-9]+$/.test(a?.id ?? '') ||
    (a.unit != null && typeof a.unit !== 'string') ||
    a.parcel_apn !== id ||
    a.county_fips !== '13157' ||
    a.state !== 'GA' ||
    typeof a.street !== 'string' ||
    !a.street.trim() ||
    typeof a.city !== 'string' ||
    !a.city.trim() ||
    typeof a.zip !== 'string' ||
    !supportedPlace(a.city, a.zip) ||
    !Object.hasOwn(a, 'unit')
  )
    throw Error('Missing, truncated, ambiguous or conflicting Jackson property record')
  const date = a.last_sold_date,
    price = a.last_sold_price
  if (
    typeof date !== 'string' ||
    date < '1800-01-01' ||
    date === '1899-12-30' ||
    date > '2026-06-03' || // Last eligible sale in release 2026-12.
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    new Date(date).toISOString().slice(0, 10) !== date ||
    (price !== null && (!Number.isSafeInteger(price) || price <= 0))
  )
    throw invalidSourceRecord;
  return a
}

const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NO SITUS|NOT ON FILE|NOT YET ASSIGNED|UNDEVELOPED|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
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
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s)
function address(number, pre, name, type, post, unit, city, zip, state = 'GA') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:GA |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
    route_number: /^(?:GA |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  }
}

function writer({ writeRelationship, writeJson, input }, capture) {
  const req = 'source_http_request'
  const link = (type, from, to) =>
    writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  async function entity(type, data, index = '') {
    const name = type + index
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, req)
    return name
  }
  async function property(fields, site, location, name, original_url) {
    await writeJson(req, capture.request)
    const doc = input.capture_documents?.[capture.name]
    if (!doc) throw Error('Missing embedded record')
    await link('source_http_request_has_source_document', req, doc)
    await entity('property', fields)
    await link('property_has_address', 'property', await entity('normalized_address', site))
    if (location)
      await link('property_has_location', 'property', await entity('location', location))
    await link(
      'property_has_file',
      'property',
      await entity('file', { name, original_url, file_format: null }),
    )
  }
  return { property, link, entity }
}

async function mapPreparedRecord(ctx) {
  const captures = ctx.input.captures.captures
  const c = captures.find((x) => x.name === 'record')
  const check = captures.find((x) => x.name === 'consideration')
  const q = c?.request?.multiValueQueryString
  const id = /"parcel_apn"='([A-Z0-9 ]+)'$/.exec(q?.where?.[0])?.[1]
  const expected = query(id)
  if (
    !id ||
    captures.length !== (check ? 3 : 2) ||
    c.name !== 'record' ||
    c.request.method !== 'GET' ||
    c.request.url !== url ||
    c.request.body != null ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    throw invalidSourceRecord;
  const a = select(JSON.parse(ctx.readCaptureBytes(c.name).toString()), id)
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&')
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street)
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = marker.exec(line)
  const separate = clean(a.unit)
  const unit = marker.exec(separate)?.[1] || separate
  if (inline && separate && inline[1] !== unit) throw invalidSourceRecord;
  if (separate && !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(separate))
    throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : ''
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : ''
  const type = suffix(words.at(-1)) ? words.pop() : ''
  const site = {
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
    county_name: 'Jackson',
  }
  if (a.property_type === 'condo' && !site.unit_identifier) throw invalidSourceRecord;
  const latitude = a.lat,
    longitude = a.lng
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude))
    throw invalidSourceRecord;
  if (!(latitude > 33.94 && latitude < 34.32 && longitude > -83.87 && longitude < -83.29))
    throw invalidSourceRecord;
  const types = {
    single_family: 'SingleFamily',
    townhouse: 'Townhouse',
    multi_family: 'MultipleFamily',
    manufactured: 'ManufacturedHome',
    apartment: 'Apartment',
    condo: 'Condominium',
    coop: 'Cooperative',
    land: 'LandParcel',
  }
  const fields = {
    parcel_identifier: a.parcel_apn,
    property_type: types[a.property_type],
    property_legal_description_text: null,
  }
  if (!Object.hasOwn(types, a.property_type)) throw Error('Unsupported property type')
  if (a.property_type !== 'land') fields.property_usage_type = 'Residential'
  if (a.year_built !== null && a.property_type !== 'land') {
    if (!/^[12]\d{3}$/.test(a.year_built) || Number(a.year_built) > 2026)
      throw Error('Invalid construction year')
    fields.property_structure_built_year = Number(a.year_built)
  }
  if (a.sqft !== null && a.property_type !== 'land') {
    if (!/^[1-9]\d+$/.test(a.sqft)) throw Error('Invalid living area')
    fields.livable_floor_area = String(a.sqft)
  }
  const { property, entity, link } = writer(ctx, c)
  const point = captures.find((x) => x.name === 'point')?.request
  const pointDoc = ctx.input.capture_documents?.point
  const args = point?.multiValueQueryString
  const want = pointQuery(a)
  if (
    !pointDoc ||
    !args ||
    point.url !== url ||
    point.method !== 'GET' ||
    point.body != null ||
    Object.keys(args).length !== Object.keys(want).length ||
    Object.keys(want).some((k) => JSON.stringify(args[k]) !== JSON.stringify(want[k]))
  )
    throw Error('Unexpected coordinate request')
  const specific = isSitePoint(JSON.parse(ctx.readCaptureBytes('point').toString()), a)
  await ctx.writeJson('source_http_request_point', point)
  await link('source_http_request_has_source_document', 'source_http_request_point', pointDoc)
  await property(
    fields,
    site,
    {
      // The group requires a location link even for an ambiguous point.
      latitude: specific ? latitude : null,
      longitude: specific ? longitude : null,
      lot: null,
      block: null,
      section: null,
      range: null,
      township: null,
    },
    'RealEstateDataset.com Jackson County GA 2026-12 (CC BY-NC 4.0)',
    href,
  )
  await link('location_has_source_http_request', 'location', 'source_http_request_point')
  const sale = { ownership_transfer_date: a.last_sold_date }
  if (a.last_sold_price !== null) {
    const req = check?.request
    const params = req?.multiValueQueryString
    const expected = considerationQuery(a)
    const doc = ctx.input.capture_documents?.consideration
    if (
      !doc ||
      !params ||
      req.url !== url ||
      req.method !== 'GET' ||
      req.body != null ||
      Object.keys(params).length !== Object.keys(expected).length ||
      Object.keys(expected).some(
        (k) =>
          !Array.isArray(params[k]) || params[k].length !== 1 || params[k][0] !== expected[k][0],
      )
    )
      throw Error('Missing or invalid consideration request')
    if (singleConsideration(JSON.parse(ctx.readCaptureBytes('consideration').toString()), a))
      sale.purchase_price_amount = a.last_sold_price
    await ctx.writeJson('source_http_request_price', req)
    await link('source_http_request_has_source_document', 'source_http_request_price', doc)
  } else if (check) throw Error('Unexpected price capture')
  await link('property_has_sales_history', 'property', await entity('sales_history', sale))
  if (check)
    await link(
      'sales_history_has_source_http_request',
      'sales_history',
      'source_http_request_price',
    )
  await link('sales_history_has_file', 'sales_history', 'file')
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
