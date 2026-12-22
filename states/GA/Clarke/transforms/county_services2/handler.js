const url =
  'https://services2.arcgis.com/xSEULKvB31odt3XQ/arcgis/rest/services/Parcel/FeatureServer/0/query'
const idPattern = /^(?=[\d A-Z]*[1-9])\d{3}[A-Z0-9]{0,2} {1,4}[A-Z]?\d{3}[A-Z0-9]{0,4}$/
function query(id) {
  if (typeof id !== 'string' || !idPattern.test(id))
    throw invalidSourceRecord;
  // The ArcGIS table has both padded and trimmed forms.
  return {
    where: ["PARCEL_NO IN ('" + id + "','" + id.padEnd(20, ' ') + "')"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function record(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  if (
    typeof r.PARCEL_NO !== 'string' ||
    r.PARCEL_NO.trimEnd() !== id ||
    !Number.isSafeInteger(r.OBJECTID) ||
    r.OBJECTID < 1 ||
    !/^\d+$/.test(r.REALKEY)
  )
    throw invalidSourceRecord;
  return r
}
function evidence(ctx) {
  const { input, writeJson, writeRelationship } = ctx
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + type + '_' + from + '_' + to, type, from, to })
  async function source(name, url, query) {
    const req = input.captures.captures.find((c) => c.name === name)?.request
    const q = req?.multiValueQueryString,
      doc = input.capture_documents?.[name]
    if (
      !q ||
      req.url !== url ||
      req.method !== 'GET' ||
      req.body != null ||
      Object.keys(q).length !== Object.keys(query).length ||
      Object.entries(query).some(
        ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
      )
    )
      throw Error('Unexpected Clarke request')
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    if (doc) await link('source_http_request_has_source_document', key, doc)
    return key
  }
  async function entity(type, data, req, index = '') {
    const key = type + index
    await writeJson(key, data)
    await link(type + '_has_source_http_request', key, req)
    return key
  }
  async function file(name, url, query, req, index = '') {
    const original_url =
      url +
      '?' +
      Object.entries(query)
        .map(
          ([k, v]) =>
            k +
            '=' +
            encodeURIComponent(v[0]).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)),
        )
        .join('&')
    return entity('file', { name, original_url }, req, index)
  }
  return { link, source, entity, file }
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
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(name) ||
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

// Only the actual parcel address and the dedicated unit column establish situs.
// CITY, STATE and ZIP beside OWNER_ADD describe the owner's mailing address.
function street(line, unit, city = '', zip = '', state = 'GA') {
  const words = clean(line).split(' '),
    number = words.shift()
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : ''
  const post = direction.test(words.at(-1)) && words.length > 2 ? words.pop() : ''
  const type = suffix(words.at(-1)) ? words.pop() : ''
  return address(number, pre, words.join(' '), type, post, unit, city, zip, state)
}
function checkUnit(legal, unit) {
  const matches = [...clean(legal).matchAll(/\bUNIT\b\s*#?\s*([A-Z0-9-]+)/g)]
  if (matches.length > 1 || matches.some((m) => m[1] !== unit))
    throw invalidSourceRecord;
}
function description(a) {
  const legal = clean(a.LEGAL_DESC)
  const subdivision =
    /^UNIT [A-Z0-9-]+ - (?:PHASE \d+ - )?([A-Z][A-Z0-9 ']+)$/.exec(legal)?.[1] ||
    /^LOT [A-Z0-9]+ BL\. [A-Z0-9]+ - ([A-Z0-9 ']+?)(?: - SEC \d+)?$/.exec(legal)?.[1]
  const lot = /\bLOT:? ([A-Z0-9]+)\b/.exec(legal)?.[1]
  const block = /\b(?:BL\.|BLK:) ([A-Z0-9]+)\b/.exec(legal)?.[1]
  return { legal: legal || null, lot: lot || null, block: block || null, subdivision }
}
async function mapPreparedRecord(ctx) {
  const [c, ...others] = ctx.input.captures.captures
  if (others.length || c?.name !== 'parcel') throw invalidSourceRecord;
  const id = /^PARCEL_NO IN \('([^']+)'/.exec(c.request.multiValueQueryString?.where?.[0])?.[1]
  const { source, entity, link, file } = evidence(ctx)
  const req = await source('parcel', url, query(id))
  const body = JSON.parse(ctx.readCaptureBytes('parcel').toString())
  const a = record(body, id)
  const { legal, lot, block, subdivision } = description(a)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (subdivision) property.subdivision = subdivision
  if (!['PARCEL', 'CONDO'].includes(a.FTR_CODE) || body.spatialReference?.wkid !== 4326)
    throw invalidSourceRecord;
  const site = parcelSite(a)
  if (a.FTR_CODE === 'CONDO') {
    if (!site.unit_identifier) throw invalidSourceRecord;
    property.property_type = 'Condominium'
  }
  const rings = body.features[0].geometry?.rings,
    ring = rings?.[0]
  if (
    rings?.length !== 1 ||
    ring.length < 4 ||
    ring.some(
      ([x, y]) =>
        !(
          Number.isFinite(x) &&
          Number.isFinite(y) &&
          x > -83.57 &&
          x < -83.19 &&
          y > 33.82 &&
          y < 34.07
        ),
    ) ||
    ring[0].join() !== ring.at(-1).join()
  )
    throw invalidSourceRecord;
  await entity('property', property, req)
  await link('property_has_address', 'property', await entity('normalized_address', site, req))
  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier: id }, req))
  await link(
    'parcel_has_geometry',
    'parcel',
    await entity(
      'geometry',
      { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) },
      req,
    ),
  )
  await link(
    'property_has_file',
    'property',
    await file('Athens-Clarke County parcel ' + id, url, query(id), req),
  )
  await link(
    'property_has_location',
    'property',
    await entity(
      'location',
      { ...center(ring), lot, block, section: null, township: null, range: null },
      req,
    ),
  )
  // Native Georgia West state plane (EPSG:2240), US survey feet. Keep the
  // published acreage separate from projected polygon area where available.
  if (!Number.isFinite(a.Shape__Area) || a.Shape__Area < 1 || !Number.isFinite(a.ACRES) || a.ACRES < 0)
    throw Error('Invalid parcel area')
  const area = Math.round(a.Shape__Area)
  const land = {
    lot_type: null,
    lot_length_feet: null,
    lot_width_feet: null,
    lot_area_sqft: area,
    lot_size_acre: a.ACRES || a.Shape__Area / 43560,
    landscaping_features: null,
    view: null,
    fencing_type: null,
    fence_height: null,
    fence_length: null,
    driveway_material: null,
    driveway_condition: null,
    lot_condition_issues: null,
  }
  if (a.FTR_CODE === 'PARCEL') await link('property_has_lot', 'property', await entity('lot', land, req))
  await owners(a, req, entity, link)
}
function person(first, last, middle) {
  const title = (s) => (s ? s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : null)
  return {
    first_name: title(first),
    last_name: title(last),
    middle_name: title(middle),
    birth_date: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}
async function owners(a, req, entity, link) {
  const name = clean(a.OWNER_NAME)
  if (!name || invalid.test(name)) return
  const keys = []
  if (/\b(?:LLC|INC|CORP|LP|LTD)$/.test(name) && !/ & | AND /.test(name)) {
    keys.push(await entity('company', { name, sunbiz_document_number: null }, req))
  } else {
    // Clarke indexes individuals surname first. Split only unambiguous
    // short forms or an explicit co-owner repeating the family name.
    if (
      /\b(?:TRUST|TRUSTEE|LLC|INC|CORP|LP|LTD|ESTATE|ET AL|HEIRS|AND|JR|SR|III|II|IV|COMPANY|CHURCH|BANK|AUTHORITY|STATE|COUNTY|ASSOCIATION|UNIVERSITY|SCHOOL|CITY|PROPERTIES|GROUP|HOLDINGS)\b/.test(
        name,
      )
    )
      return
    const pair = /^([A-Z'-]+) ([A-Z'-]+) ([A-Z]) & ([A-Z'-]+) ([A-Z]) \1 JTROS$/.exec(name)
    const one = /^([A-Z'-]+) ([A-Z'-]+)(?: ([A-Z'-]+))?$/.exec(name)
    if (pair) {
      keys.push(
        await entity('person', person(pair[2], pair[1], pair[3]), req, '_1'),
        await entity('person', person(pair[4], pair[1], pair[5]), req, '_2'),
      )
    } else if (one) keys.push(await entity('person', person(one[2], one[1], one[3]), req))
  }
  if (!keys.length) return
  let mail
  const line = clean(a.OWNER_ADD),
    city = clean(a.CITY),
    zip = clean(a.ZIP),
    state = clean(a.STATE)
  const unit = / (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+)$/.exec(line)
  if (city && /^[A-Z]{2}$/.test(state) && /^\d{5}(-\d{4})?$/.test(zip) && /^[1-9]/.test(line)) {
    try {
      mail = street(unit ? line.slice(0, unit.index) : line, unit?.[1] || '', city, zip, state)
    } catch {
      /* Unsupported mailing formats do not invalidate situs. */
    }
  }
  if (mail) await entity('normalized_address', mail, req, '_mail')
  for (const k of keys) {
    const type = k.split('_')[0]
    await link(type + '_has_property', k, 'property')
    if (mail) await link(type + '_has_mailing_address', k, 'normalized_address_mail')
  }
}
function parcelSite(a) {
  const line = clean(a.PAR_ADD),
    unit = clean(a.unit)
  if (
    !Object.hasOwn(a, 'unit') ||
    typeof a.PAR_ADD !== 'string' ||
    !line ||
    !clean(a.HOUSE) ||
    !clean(a.STNAM_TYP) ||
    line !== clean(a.HOUSE) + ' ' + clean(a.STNAM_TYP) ||
    (clean(a.FLOOR) && !unit)
  )
    throw invalidSourceRecord;
  checkUnit(a.LEGAL_DESC, unit)
  return { ...street(line, unit), county_name: 'Clarke' }
}

// Compute the planar centroid of the returned WGS84 ring in local offsets.
// It locates the property only. Do not assign it to an address point.
function center(ring) {
  const [x0, y0] = ring[0]
  let area = 0,
    mx = 0,
    my = 0
  for (let i = 1; i < ring.length; i++) {
    const x = ring[i - 1][0] - x0,
      y = ring[i - 1][1] - y0,
      u = ring[i][0] - x0,
      v = ring[i][1] - y0
    const weight = x * v - u * y
    area += weight
    mx += weight * (x + u)
    my += weight * (y + v)
  }
  if (!area) throw invalidSourceRecord;
  const longitude = x0 + mx / (3 * area),
    latitude = y0 + my / (3 * area)
  let inside = false
  for (let i = 1; i < ring.length; i++) {
    const [x, y] = ring[i - 1],
      [u, v] = ring[i]
    if (y > latitude !== v > latitude && longitude < x + ((u - x) * (latitude - y)) / (v - y))
      inside = !inside
  }
  return inside ? { latitude, longitude } : {}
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
