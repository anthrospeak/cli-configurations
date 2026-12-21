const url =
  'https://services2.arcgis.com/xSEULKvB31odt3XQ/arcgis/rest/services/AllParcelValues/FeatureServer/1/query'
const tableUrl = url.slice(0, -'/query'.length)
const tableQuery = { f: ['json'] }
function rollYear(table) {
  const match = /^REALPROP(\d{4})$/.exec(table?.name)
  if (!match || table.error || table.id !== 1 || table.type !== 'Table' ||
      table.serviceItemId !== '1e8cdac3a4304bbba56390b92182b2f9')
    throw invalidSourceRecord;
  return Number(match[1])
}
const idPattern = /^(?=[\d A-Z]*[1-9])\d{3}[A-Z0-9]{0,2} {1,4}[A-Z]?\d{3}[A-Z0-9]{0,4}$/
function query(id) {
  if (typeof id !== 'string' || !idPattern.test(id))
    throw invalidSourceRecord;
  // The ArcGIS table has both padded and trimmed forms.
  return {
    where: ["PARCEL_NO IN ('" + id + "','" + id.padEnd(20, ' ') + "')"],
    outFields: ['*'],
    returnGeometry: ['false'],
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
  const captures = ctx.input.captures.captures
  const c = captures.find(x => x.name === 'parcel')
  if (captures.length !== 2 || !c || !captures.some(x => x.name === 'roll'))
    throw invalidSourceRecord;
  const id = /^PARCEL_NO IN \('([^']+)'/.exec(c.request.multiValueQueryString?.where?.[0])?.[1]
  const { source, entity, link, file } = evidence(ctx)
  const req = await source('parcel', url, query(id))
  const rollRequest = await source('roll', tableUrl, tableQuery)
  const table = JSON.parse(ctx.readCaptureBytes('roll').toString())
  const yearOfRoll = rollYear(table)
  const body = JSON.parse(ctx.readCaptureBytes('parcel').toString())
  const a = record(body, id)
  const { legal, lot, block, subdivision } = description(a)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (subdivision) property.subdivision = subdivision
  const value = (v) => (clean(v) === 'NULL' ? '' : clean(v))
  const unit = value(a.UNIT),
    zip = value(a.ZIP)
  if (
    !Object.hasOwn(a, 'UNIT') ||
    !Number.isInteger(a.HOUSE_NO) ||
    a.HOUSE_NO <= 0 ||
    value(a.EXTENSION) ||
    !value(a.STREET_NAM) ||
    (value(a.UNITTYPE) && !unit) ||
    (zip && !/^30\d{3}(-\d{4})?$/.test(zip)) ||
    (value(a.PARCEL_NO2) && a.PARCEL_NO2.trim() !== id) ||
    String(a.REALKEY) !== a.Supakey
  )
    throw invalidSourceRecord;
  checkUnit(legal, unit)
  const site = {
    ...address(
      String(a.HOUSE_NO),
      value(a.STDIRECT),
      value(a.STREET_NAM),
      value(a.STTYPE),
      '',
      unit,
      '',
      zip,
    ),
    county_name: 'Clarke',
  }
  const lat = a.LAT,
    lon = a.LON
  const loc = {
    lot: value(a.SUBD_LOT) || lot,
    block: value(a.SUBD_BLK) || block,
    section: null,
    range: null,
    township: null,
  }
  if ((lot && loc.lot !== lot) || (block && block !== loc.block))
    throw invalidSourceRecord;
  if (lat || lon) {
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < 33.82 ||
      lat > 34.07 ||
      lon < -83.57 ||
      lon > -83.19
    )
      throw Error('Invalid assessment coordinates')
    loc.latitude = lat
    loc.longitude = lon
  }
  const zone = value(a.ZONINGCODE)
  if (zone) property.zoning = zone
  if (subdivision && value(a.SUBD_NAME) && subdivision !== value(a.SUBD_NAME))
    throw Error('Conflicting subdivisions')
  if (value(a.SUBD_NAME)) property.subdivision = value(a.SUBD_NAME)
  if (unit && /\bCONDO(?:MINIUM)?\b/.test(clean(a.COMMENT1))) property.property_type = 'Condominium'
  // Georgia Department of Revenue real-property digest classes.
  const use = {
    R: 'Residential',
    C: 'Commercial',
    I: 'Industrial',
    A: 'Agricultural',
    V: 'Conservation',
  }[value(a.DIGCLASS)]
  if (use) property.property_usage_type = use
  await entity('property', property, req)
  await link('property_has_address', 'property', await entity('normalized_address', site, req))
  await link('property_has_location', 'property', await entity('location', loc, req))
  const document = await file('Athens-Clarke AllParcelValues ' + table.name + ' ' + id, url, query(id), req)
  await link('property_has_file', 'property', document)
  // The table names the roll. The parcel independently labels the preceding history.
  if (a.HISTYR1 !== yearOfRoll - 2) throw Error('Conflicting valuation history and roll year')
  const annual = [
    [yearOfRoll, a.CURR_VAL],
    [yearOfRoll - 1, a.PREV_VAL],
  ]
  for (let n = 1; n <= 3; n++) {
    const year = a['HISTYR' + n],
      total = a['HISTVAL' + n]
    if (!year && !total) continue
    if (year !== yearOfRoll - 1 - n) throw invalidSourceRecord;
    annual.push([year, total])
  }
  let count = 0
  for (const [tax_year, total] of annual) {
    if (total == null || total === 0) continue
    if (!Number.isSafeInteger(total) || total < 0) throw Error('Invalid parcel value')
    const tax = {
      tax_year,
      property_market_value_amount: total,
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    // A_VALUE and P_VALUE are alternative land components. Keep accessory
    // values in total FMV without treating them as building-only value.
    if (tax_year === yearOfRoll) {
      const parts = [a.A_VALUE, a.P_VALUE, a.FMVRES, a.FMVCOM, a.FMVACC]
      if (
        parts.every((n) => Number.isSafeInteger(n) && n >= 0) &&
        parts.reduce((x, y) => x + y) === total
      ) {
        tax.property_land_amount = a.A_VALUE + a.P_VALUE
        tax.property_building_amount = a.FMVRES + a.FMVCOM
      }
    }
    const key = await entity('tax', tax, req, '_' + tax_year)
    await link('tax_has_source_http_request', key, rollRequest)
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, document)
    count++
  }
  if (!count) throw Error('No usable assessment history')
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
