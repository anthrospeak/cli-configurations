// Columbia County GIS. Layer 1054 is the address detail for the requested
// parcel. ParcelFacilityID also identifies the parcel on the assessor map.
const root = 'https://gis.columbiacountyga.gov/host/rest/services/'
const maps = root + 'MapsOnline/QueryLayers_View/MapServer/'
const mainURL = root + 'Applications/iasParcelsWM/MapServer/1003/query'
const key = 'ParcelNum'
function requests(id) {
  if (typeof id !== 'string' || !/^(?=.*[1-9])[A-Z0-9]\d{2}[ A-Z]\d{3}[A-Z0-9]{0,4}$/.test(id))
    throw invalidSourceRecord;
  const get = (url, field, polygon) => ({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [field + "='" + id + "'"],
      outFields: ['*'],
      returnGeometry: [String(polygon)],
      ...(polygon ? { outSR: ['4326'] } : {}),
      f: ['json'],
    },
  })
  return { records: get(mainURL, key, true), site: get(maps + '1054/query', 'PARCELGIS', false) }
}
function rows(body, field, id) {
  if (
    body?.error ||
    body?.exceededTransferLimit ||
    !Array.isArray(body?.features) ||
    !body.features.length
  )
    throw invalidSourceRecord;
  const seen = new Set()
  return body.features.map(({ attributes: r }) => {
    if (
      r?.[field] !== id ||
      !Number.isSafeInteger(r.OBJECTID) ||
      r.OBJECTID <= 0 ||
      seen.has(r.OBJECTID)
    )
      throw invalidSourceRecord;
    seen.add(r.OBJECTID)
    return r
  })
}
function primary(points) {
  const matches = points.filter((p) => p.ISPRIMARY === 'YES')
  if (
    matches.length !== 1 ||
    matches[0].STATUS !== 'A' ||
    points.some((p) => !['YES', 'NO'].includes(p.ISPRIMARY))
  )
    throw Error('Expected one active primary address')
  return matches[0]
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const placeholder =
  /\b(?:UNKNOWN|UNDEFINED|NOT APPLICABLE|NO STREET|UNLOCATED|UNNAMED|UNASSIGNED|NO NAME|NONE|VOID|NULL|NA|N A|UNK|TBD|TBA|PENDING|MISSING|MULTIPLE|VARIOUS|VACANT|UNAVAILABLE|NOT AVAILABLE|NOT ASSIGNED|TEST|ADDRESS|PLACEHOLDER|REDACTED|X+)\b/
const types = {
  RD: 'ROAD',
  ST: 'STREET',
  LN: 'LANE',
  DR: 'DRIVE',
  BLVD: 'BOULEVARD',
  CT: 'COURT',
  CIR: 'CIRCLE',
  AVE: 'AVENUE',
  TER: 'TERRACE',
  WAY: 'WAY',
  HWY: 'HIGHWAY',
  PL: 'PLACE',
  TRL: 'TRAIL',
  XING: 'CROSSING',
  PKWY: 'PARKWAY',
  CV: 'COVE',
  RUN: 'RUN',
  LOOP: 'LOOP',
  TRCE: 'TRACE',
  GRV: 'GROVE',
  BND: 'BEND',
  CRK: 'CREEK',
  PT: 'POINT',
  PASS: 'PASS',
  PATH: 'PATH',
  RDG: 'RIDGE',
  WALK: 'WALK',
  SQ: 'SQUARE',
  LNDG: 'LANDING',
  HOLW: 'HOLLOW',
  HL: 'HILL',
  VW: 'VIEW',
  PARK: 'PARK',
  GLN: 'GLEN',
  KNL: 'KNOLL',
  BLF: 'BLUFF',
  SPUR: 'SPUR',
}
const units = { APT: 'APARTMENT', STE: 'SUITE', UNIT: 'UNIT', LOT: 'LOT' }
const join = (...a) => a.filter(Boolean).join(' ')
function normalized(number, pre, name, type, post, unit, city, state, zip) {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !Object.hasOwn(types, type) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|SUITE|UNIT|BLDG|STE|LOT|BOX|MAIL|PARCEL|P O|PO)\b/.test(name) ||
    [pre, post].some((v) => v && !/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(v)) ||
    [unit, city, name].some((v) => placeholder.test(v.replace(/[./]/g, ' '))) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^(?!00000)\d{5}(-\d{4})?$/.test(zip)
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: type[0] + type.slice(1).toLowerCase(),
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    city_name: city,
    state_code: state,
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    route_number: null,
  }
}
function situs(p) {
  const number = String(p.ADDRESSNUM) + clean(p.SUFFIX),
    name = clean(p.STREETNAME),
    pre = clean(p.PREDIR),
    post = clean(p.POSTDIR),
    type = clean(p.STREETTYPE),
    unit = clean(p.UNITADDRESS),
    kind = clean(p.UNITTYPE)
  if (
    !Number.isSafeInteger(p.ADDRESSNUM) ||
    !/^PIN\d+$/.test(p.PARCELFACILITYID) ||
    !Object.hasOwn(p, 'BLDG') ||
    (p.BLDG != null && p.BLDG !== 0) ||
    !Object.hasOwn(p, 'UNITADDRESS') ||
    !Object.hasOwn(p, 'UNITTYPE') ||
    typeof p.STREETNAME !== 'string' ||
    typeof p.CITY !== 'string' ||
    typeof p.ZIP !== 'string' ||
    p.STATE !== 'GA' ||
    !/^30[89]\d{2}$/.test(p.ZIP) ||
    !!unit !== !!kind ||
    (kind && !Object.hasOwn(units, kind)) ||
    clean(p.FULLADDABBREV) !== join(number, pre, name, type, post, kind, unit) ||
    clean(p.FULLADDRESS) !== join(number, pre, name, types[type], post, units[kind], unit)
  )
    throw invalidSourceRecord;
  return {
    ...normalized(number, pre, name, type, post, unit, clean(p.CITY), p.STATE, p.ZIP),
    county_name: 'Columbia',
  }
}
function point(longitude, latitude) {
  if (
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    longitude <= -82.7 ||
    longitude >= -81.9 ||
    latitude <= 33.2 ||
    latitude >= 33.9
  )
    throw invalidSourceRecord;
  return { latitude, longitude }
}
function date(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s)
  if (!m) throw Error('Missing or malformed date')
  const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (
    iso < '1800-01-01' ||
    ['1899-12-30', '1900-01-01', '1901-01-01', '9999-12-31'].includes(iso) ||
    new Date(iso).toISOString().slice(0, 10) !== iso
  )
    throw invalidSourceRecord;
  return iso
}
async function read(ctx) {
  const captures = ctx.input.captures.captures
  if (captures.length !== 2) throw invalidSourceRecord;
  const id = /^[A-Z_a-z]+='([^']+)'$/.exec(
    captures.find((c) => c.name === 'records')?.request?.multiValueQueryString?.where?.[0],
  )?.[1]
  const plan = requests(id)
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: 'rel_' + type + '_' + from + '_' + to, type, from, to })
  const req = (n) => 'source_http_request_' + n
  async function entity(type, fields, n = 'records', suffix = '') {
    const k = type + suffix
    await ctx.writeJson(k, fields)
    await link(type + '_has_source_http_request', k, req(n))
    return k
  }
  function file(n, label, suffix = '') {
    const { url, multiValueQueryString: q } = plan[n]
    const original_url =
      url +
      '?' +
      Object.entries(q)
        .map(
          ([k, v]) =>
            k + '=' + encodeURIComponent(v[0]).replaceAll("'", '%27').replaceAll('*', '%2A'),
        )
        .join('&')
    return entity('file', { name: 'Columbia GA ' + label + ' ' + id, original_url }, n, suffix)
  }
  function parse(n) {
    const r = captures.find((c) => c.name === n)?.request,
      want = plan[n],
      q = r?.multiValueQueryString
    if (
      r?.url !== want.url ||
      r.method !== 'GET' ||
      r.body != null ||
      Object.keys(r).some((k) => !['url', 'method', 'multiValueQueryString'].includes(k)) ||
      !q ||
      Object.keys(q).length !== Object.keys(want.multiValueQueryString).length ||
      Object.entries(want.multiValueQueryString).some(
        ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
      )
    )
      throw Error('Unexpected GIS request')
    return JSON.parse(ctx.readCaptureBytes(n).toString())
  }
  const body = parse('records'),
    data = rows(body, key, id),
    points = rows(parse('site'), 'PARCELGIS', id),
    p = primary(points),
    address = situs(p),
    coordinates = point(p.LONG, p.LAT)
  for (const n of Object.keys(plan)) {
    await ctx.writeJson(req(n), plan[n])
    const doc = ctx.input.capture_documents?.[n]
    if (doc) await link('source_http_request_has_source_document', req(n), doc)
  }
  async function property(fields, lot = null, block = null) {
    await entity('property', {
      parcel_identifier: id,
      property_type: 'LandParcel',
      property_legal_description_text: null,
      ...fields,
    })
    await link(
      'property_has_address',
      'property',
      await entity('normalized_address', address, 'site'),
    )
    await link(
      'property_has_location',
      'property',
      await entity(
        'location',
        { lot, block, township: null, range: null, section: null, ...coordinates },
        'site',
      ),
    )
    if (lot || block) await link('location_has_source_http_request', 'location', req('records'))
    await link('property_has_file', 'property', await file('site', 'primary address', '_site'))
  }
  return { body, data, p, address, coordinates, property, link, entity, file, req }
}
async function assessor(ctx) {
  const result = await read(ctx)
  const { data, p, address, entity, property, link, file, req } = result
  const [a] = data
  const legal = [a.Tax_Legal_Description1, a.Tax_Legal_Description2, a.Tax_Legal_Description3]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  if (
    data.length !== 1 ||
    a.ParcelFacilityID !== p.PARCELFACILITYID ||
    a.Tax_Street_Number !== p.ADDRESSNUM ||
    clean(a.Tax_Physical_Address) !== clean(p.FULLADDABBREV) ||
    clean(a.Tax_Road_Name) !==
      join(clean(p.PREDIR), clean(p.STREETNAME), clean(p.STREETTYPE), clean(p.POSTDIR)) ||
    [...legal.matchAll(/\bUNIT\s*#?\s*([A-Z0-9-]+)/g)].some((m) => m[1] !== address.unit_identifier)
  )
    throw invalidSourceRecord;
  const year = a.Tax_Year,
    land = a.Tax_Land_Value,
    improvements = a.Tax_Improvement_Value,
    total = a.Tax_Total_Value
  if (
    !Number.isInteger(year) ||
    year < 1900 ||
    year > 2100 ||
    (clean(a.Tax_DueDate) && date(a.Tax_DueDate).slice(0, 4) !== String(year)) ||
    ![land, improvements, total].every((v) => Number.isFinite(v) && v >= 0) ||
    total <= 0 ||
    Math.abs(land + improvements - total) > 0.001
  )
    throw invalidSourceRecord;
  const fields = { property_legal_description_text: legal || null }
  if (a.Tax_MobileHome_Flag === 'Y' && a.Tax_MobileHome_Num === 1 && a.Tax_Total_Buildings === 1)
    fields.structure_form = 'MobileHome'
  if (
    a.Tax_Conservation_Use_Flag === 'Y' &&
    a.Tax_Conservation_Use_Acreage > 0 &&
    a.Tax_Conservation_Use_Acreage === a.Tax_Deed_Acreage
  )
    fields.property_usage_type = 'Conservation'
  if (a.Tax_Total_Buildings === 1) {
    for (const [k, v] of [
      ['property_structure_built_year', a.Tax_Actual_Year_Built],
      ['property_effective_built_year', a.Tax_Effective_Year_Built],
    ]) {
      if (v == null || v === 0) continue
      if (!Number.isInteger(v) || v < 1600 || v > year) throw invalidSourceRecord;
      fields[k] = v
    }
    if (a.Tax_Percent_Complete === '100' && improvements > 0) fields.build_status = 'Improved'
  }
  const lot = /\bLOT\s+([A-Z0-9-]+)\b/.exec(legal)?.[1] || null
  const block = /\b(?:BLK|BLOCK)\s+([A-Z0-9-]+)\b/.exec(legal)?.[1] || null
  await property(fields, lot, block)
  await link('normalized_address_has_source_http_request', 'normalized_address', req('records'))
  const document = await file('records', 'assessor parcel')
  await link('property_has_file', 'property', document)
  // Tax_Taxes is zero on paid records. It is not an annual levy.
  await link(
    'property_has_tax',
    'property',
    await entity('tax', {
      tax_year: year,
      property_land_amount: land,
      property_building_amount: improvements,
      property_market_value_amount: total,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }),
  )
  return { ...result, a, document }
}
function owner(value) {
  const name = clean(value).replace(/ &$/, '')
  if (!name || placeholder.test(name) || / & | AND | ET AL| TRUST| HEIRS| ESTATE/.test(name)) return
  if (/\b(?:LLC|INC|CORP|LP|LTD)$/.test(name))
    return ['company', { name, sunbiz_document_number: null }]
  const suffixes = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }
  if (
    /\b(?:LLC|INC|BANK|COMPANY|CITY|CHURCH|COUNTY|SCHOOL|AUTHORITY|UNIVERSITY|STATE|HOLDINGS|PROPERTIES|TRUSTEE|FOUNDATION|ASSOCIATION|GROUP|DEVELOPMENT|PARTNERSHIP|INVESTMENTS)\b/.test(
      name,
    )
  )
    return
  const m = /^([A-Z'-]+) ([A-Z'-]+)(?: (JR|SR|II|III|IV)| ([A-Z'-]+))?$/.exec(name)
  if (!m) return
  const title = (s) => (s ? s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : null)
  // A full fixed-width field may end in a truncated middle name.
  if (name.length >= 30 && !m[4]) return
  return [
    'person',
    {
      last_name: title(m[1]),
      first_name: title(m[2]),
      middle_name: name.length >= 30 ? null : title(m[4]),
      suffix_name: suffixes[m[3]] || null,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
function mailing(a) {
  if (clean(a.Tax_Mailing_Address2)) return
  const words = clean(a.Tax_Mailing_Address1).split(' ')
  const number = words.shift()
  const unit = Object.hasOwn(units, words.at(-2)) ? words.splice(-2)[1] : ''
  const type = words.pop()
  const pre = /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : ''
  try {
    return normalized(
      number,
      pre,
      words.join(' '),
      type,
      '',
      unit,
      clean(a.Tax_Mailing_City),
      clean(a.Tax_Mailing_State),
      clean(a.Tax_Mailing_Zipcode),
    )
  } catch {
    return undefined
  }
}
async function owners(a, entity, link) {
  const people = [owner(a.Tax_OwnerName1)]
  if (/ &$/.test(clean(a.Tax_OwnerName1))) people.push(owner(a.Tax_OwnerName2))
  const mail = mailing(a)
  let address
  for (const [i, entry] of people.entries()) {
    if (!entry) continue
    const [type, value] = entry
    const person = await entity(type, value, 'records', '_' + (i + 1))
    await link(type + '_has_property', person, 'property')
    if (mail) {
      if (!address) address = await entity('normalized_address', mail, 'records', '_mail')
      await link(type + '_has_mailing_address', person, address)
    }
  }
}
async function lastTransfer(a, entity, link) {
  if (!clean(a.Tax_Last_Sale_Date)) return
  const iso = date(a.Tax_Last_Sale_Date)
  const sale = { ownership_transfer_date: iso }
  const price = a.Tax_SaleAmount
  if (price != null && (!Number.isSafeInteger(price) || price < 0))
    throw invalidSourceRecord;
  if (
    price > 0 &&
    !/MULTI|ADJOIN|OTHER PARCEL|LAND SPLIT|ASSEMBL|BULK|PACKAGE|ADDITIONAL (?:LAND|LOT)|\d+ PARCEL/.test(
      clean(a.Tax_SaleInstrument_Description),
    )
  )
    sale.purchase_price_amount = price
  await link('property_has_sales_history', 'property', await entity('sales_history', sale))
  const deed = {}
  if (clean(a.Tax_Deed_Book)) deed.book = clean(a.Tax_Deed_Book)
  if (clean(a.Tax_Deed_Page)) deed.page = clean(a.Tax_Deed_Page)
  const kind = {
    'QUIT CLAIM': 'Quitclaim Deed',
    'WARRANTY DEED': 'Warranty Deed',
    'CORRECTIVE DEED': 'Correction Deed',
    'GIFT DEED': 'Gift Deed',
  }[clean(a.Tax_SaleInstrument_Description)]
  if (kind) deed.deed_type = kind
  if (
    a.Tax_SaleInstrument === 'GIFT' &&
    clean(a.Tax_SaleInstrument_Description) === 'LOVE AND AFFECTION'
  )
    deed.deed_type = 'Gift Deed'
  if (Object.keys(deed).length)
    await link('sales_history_has_deed', 'sales_history', await entity('deed', deed))
}
async function mapPreparedRecord(ctx) {
  const { a, body, coordinates, link, entity } = await assessor(ctx)
  await link(
    'property_has_parcel',
    'property',
    await entity('parcel', { parcel_identifier: a.ParcelNum }),
  )
  await link(
    'normalized_address_has_geometry',
    'normalized_address',
    await entity('geometry', coordinates, 'site', '_site'),
  )
  const rings = body.features[0].geometry?.rings
  if (
    body.spatialReference?.wkid !== 4326 ||
    rings?.length !== 1 ||
    rings[0].length < 4 ||
    rings[0][0].join() !== rings[0].at(-1).join()
  )
    throw invalidSourceRecord;
  await link(
    'parcel_has_geometry',
    'parcel',
    await entity('geometry', { polygon: rings[0].map(([x, y]) => point(x, y)) }),
  )
  const acres = a.Tax_Deed_Acreage || a.GIS_Calculated_Acres
  if (!Number.isFinite(acres) || acres <= 0) throw Error('Invalid acreage')
  const area = a.Tax_Square_Foot_Lot || Math.round(acres * 43560)
  if (!Number.isSafeInteger(area) || area < 1) throw invalidSourceRecord;
  await link(
    'property_has_lot',
    'property',
    await entity('lot', {
      lot_size_acre: acres,
      lot_area_sqft: area,
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      view: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    }),
  )
  const count = a.Tax_Total_Buildings
  if (count != null) {
    if (!Number.isSafeInteger(count) || count < 0) throw Error('Invalid building count')
    const structure = {
      architectural_style_type: null,
      attachment_type: null,
      exterior_wall_material_primary: null,
      exterior_wall_material_secondary: null,
      exterior_wall_condition: null,
      exterior_wall_insulation_type: null,
      flooring_material_primary: null,
      flooring_material_secondary: null,
      subfloor_material: null,
      flooring_condition: null,
      interior_wall_structure_material: null,
      interior_wall_surface_material_primary: null,
      interior_wall_surface_material_secondary: null,
      interior_wall_finish_primary: null,
      interior_wall_finish_secondary: null,
      interior_wall_condition: null,
      roof_covering_material: null,
      roof_underlayment_type: null,
      roof_structure_material: null,
      roof_design_type: null,
      roof_condition: null,
      roof_age_years: null,
      gutters_material: null,
      gutters_condition: null,
      roof_material_type: null,
      foundation_type: null,
      foundation_material: null,
      foundation_waterproofing: null,
      foundation_condition: null,
      ceiling_structure_material: null,
      ceiling_surface_material: null,
      ceiling_insulation_type: null,
      ceiling_height_average: null,
      ceiling_condition: null,
      exterior_door_material: null,
      interior_door_material: null,
      window_frame_material: null,
      window_glazing_type: null,
      window_operation_type: null,
      window_screen_material: null,
      primary_framing_material: null,
      secondary_framing_material: null,
      structural_damage_indicators: null,
    }
    structure.number_of_buildings = count
    const stories = /^([1-9]\d*(?:\.5)?) STORY$/.exec(clean(a.Tax_Improvement_Description))
    if (count === 1 && stories) structure.number_of_stories = Number(stories[1])
    await link('property_has_structure', 'property', await entity('structure', structure))
  }
  await owners(a, entity, link)
  await lastTransfer(a, entity, link)
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
