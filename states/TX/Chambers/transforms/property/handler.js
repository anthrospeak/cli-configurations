// City of Baytown, Parcels (ArcGIS item 2adbad5183de45c8bf90cf9d0b7c5e97).
// Use the city's string ParcelID, never convert a CAD account or use mailing fields.
const url =
  'https://services8.arcgis.com/2iaYWEMdQLPv0ZUw/arcgis/rest/services/Parcels/FeatureServer/0/query'
const fields = 'ParcelID,County,PropertyAd,PropertyCi,PropertySt,PropertyZi,LegalDescr'
const valid = (id) => typeof id === 'string' && /^(?!0+$)\d{1,13}$/.test(id)
const query = (id) => ({
  where: ["County='Chambers' AND ParcelID='" + id + "'"],
  outFields: [fields],
  returnGeometry: ['true'],
  returnCentroid: ['true'],
  outSR: ['4326'],
  resultRecordCount: ['2'],
  f: ['json'],
})
function parcel(data, id) {
  if (
    !valid(id) ||
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1
  )
    return null
  const p = data.features[0]?.attributes
  const keys = fields.split(',')
  if (
    !p ||
    Object.keys(p).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(p, k)) ||
    p.ParcelID !== id ||
    p.County !== 'Chambers'
  )
    return null
  return p
}
class InvalidEvidence extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
function text(v) {
  if (v != null && typeof v !== 'string') throw new InvalidEvidence('INVALID_TEXT_FIELD')
  return (v ?? '').trim().replace(/\s+/g, ' ')
}
const upper = (v) => text(v).toUpperCase()
function facts(p, data) {
  const legal = text(p.LegalDescr)
  const address = /^([1-9]\d{0,5}[A-Z]?) (.+)$/.exec(upper(p.PropertyAd))
  const city = upper(p.PropertyCi)
  const zip = /^(775\d{2})(?:-?(\d{4}))?$/.exec(text(p.PropertyZi))
  if (
    !address ||
    /^9{5}/.test(address[1]) ||
    upper(p.PropertySt) !== 'TX' ||
    !zip ||
    !/^[A-Z][A-Z .'-]+$/.test(city) ||
    /^(?:N A|NA|UNKNOWN|UNASSIGNED|NONE|NULL|TBD|TEXAS|TX|UNAVAILABLE|REDACTED|NO CITY|MISSING|INVALID|TEST|NOT APPLICABLE|NOT AVAILABLE|UNDEFINED|X+)$/.test(
      city,
    )
  )
    throw new InvalidEvidence('INVALID_SITUS')

  const [, number, parts] = address
  const dir = /^(?:[NS][EW]?|[EW])$/
  const full = {
    ROAD: 'RD', STREET: 'ST', DRIVE: 'DR', BOULEVARD: 'BLVD', CIRCLE: 'CIR',
    LANE: 'LN', AVENUE: 'AVE', COURT: 'CT', PARKWAY: 'PKWY', TRAIL: 'TRL',
    HIGHWAY: 'HWY', PLACE: 'PL', TERRACE: 'TER',
  }
  const suffix =
    /^(?:ST|RD|DR|LN|CT|CV|AVE|BLVD|TRL|WAY|HWY|LOOP|PL|PKWY|CIR|TER|PT|BND|PATH|RUN|WALK|PASS|XING)$/
  const match = / (?:#\s*|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(parts)
  const unit = match?.[1] ?? null
  const words = (match ? parts.slice(0, match.index) : parts).split(' ')
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const tail = words.at(-1)
  const type = suffix.test(tail) ? tail : full[tail]
  if (type) words.pop()
  const street = words.join(' ')
  const route = /^(?:SH|FM|HWY|CR|COUNTY ROAD|STATE HIGHWAY|BUSINESS SH) (\d+[A-Z]?)$/.exec(street)
  const bad =
    /\b(?:APT|UNIT|SUITE|STE|LOT|BLDG|BOX|UNNAMED|VACANT|UNDEVELOPED|TBD|TBA|PENDING|UNKNOWN|UNASSIGNED|NONE|NA|N A|NULL|NOT AVAILABLE|MISSING|MULTIPLE|VARIOUS|NO NAME|NO SITUS|NOT ASSIGNED|NOT APPLICABLE|UNLOCATED|UNDETERMINED|UNLISTED|NO SITE|NO STREET|NOT PROVIDED|UNAVAILABLE|ADDRESS|REDACTED|CONFIDENTIAL|TEST|UNK|UNDEFINED|NONAME)\b|^X+$/
  if (
    !/[A-Z]/.test(street) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) ||
    /^\d+ /.test(street) ||
    words.some((w) => dir.test(w) || /^(?:AND|OR|AT)$/.test(w)) ||
    suffix.test(words.at(-1)) ||
    (type && full[words.at(-1)]) ||
    bad.test(street.replaceAll('.', '')) ||
    (!route && / \d+[A-Z]?$/.test(street)) ||
    (unit && (bad.test(unit) || /^0+$/.test(unit)))
  )
    throw new InvalidEvidence('AMBIGUOUS_STREET')
  const condo = /\bCONDO(?:S|MINIUMS?)?\b/i.test(legal)
  const units = [...legal.toUpperCase().matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
  if (
    (condo && !unit) ||
    units.length > 1 ||
    units.some((m) => m[1] !== unit) ||
    /\bUNITS?\s+#?[A-Z0-9-]+\s*(?:,\s*[A-Z]?\d+[A-Z]?\b(?![.%])|&|AND\b)/i.test(legal)
  )
    throw new InvalidEvidence('AMBIGUOUS_CONDO_UNIT')
  const site = {
    country_code: 'US',
    state_code: 'TX',
    county_name: p.County,
    city_name: city,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: type ? type[0] + type.slice(1).toLowerCase() : null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: route?.[1] ?? null,
  }
  const property = {
    parcel_identifier: p.ParcelID,
    property_type: condo ? 'Unit' : 'LandParcel',
    property_legal_description_text: legal || null,
  }
  // Only extract unambiguous, explicitly labelled lot and block numbers.
  const singleLot = !/\b(?:LTS|LOTS|PART|PT|LESS|EXCEPT|PORTION)\b|&|,|\bAND\b/i.test(legal)
  const lot = singleLot ? /^(?:LT|LOT) (\d+[A-Z]?) (?=[A-Z])/i.exec(legal)?.[1] ?? null : null
  const block = (legal.match(/\b(?:BLK|BLOCK)\b/gi) ?? []).length === 1
    ? /\b(?:BLK|BLOCK) ([A-Z0-9]+)(?= [A-Z]|$)(?! (?:AND|THRU|TO)\b)/i.exec(legal)?.[1] ?? null : null
  const feature = data.features[0],
    pt = feature.centroid
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !point(pt?.x, pt?.y)
  )
    throw new InvalidEvidence('INVALID_LOCATION')
  const location = {
    latitude: pt.y,
    longitude: pt.x,
    township: null,
    range: null,
    section: null,
    block: block || null,
    lot,
  }
  return { site, property, location }
}
function point(x, y) {
  return Number.isFinite(x) && Number.isFinite(y) && x > -95.12 && x < -94.69 && y > 29.64 && y < 29.98
}
function read(ctx) {
  const { captures, request_identifier, sourceUrl } = ctx.input.captures ?? {}
  if (!Array.isArray(captures) || captures.length !== 1 || captures[0]?.name !== 'parcel')
    return { outcome: ctx.reject('INVALID_CAPTURE_SET') }
  const request = captures[0].request
  const q = request?.multiValueQueryString
  const id = /^County='Chambers' AND ParcelID='(\d+)'$/.exec(q?.where?.[0])?.[1]
  if (!valid(id) || (request_identifier !== undefined && request_identifier !== id))
    return { outcome: ctx.reject('INVALID_PARCEL_SELECTOR') }
  const expected = query(id)
  const href =
    url +
    '?' +
    Object.entries(expected)
      .map(
        ([k, [v]]) => k + '=' + encodeURIComponent(v).replaceAll("'", '%27').replaceAll('%20', '+'),
      )
      .join('&')
  if (
    request?.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).sort().join() !== 'method,multiValueQueryString,url' ||
    (sourceUrl !== undefined && sourceUrl !== href) ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(
      ([k, [v]]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
    )
  )
    return { outcome: ctx.reject('INVALID_PARCEL_SERVICE_REQUEST') }
  const doc = ctx.input.capture_documents?.parcel
  if (!doc) return { outcome: ctx.block('EMBED_CAPTURES_REQUIRED') }
  const raw = ctx.readCaptureBytes('parcel').toString()
  let d
  try {
    d = JSON.parse(raw)
  } catch {
    return { outcome: ctx.reject('INVALID_PARCEL_SERVICE_JSON') }
  }
  if ([429, 502, 503, 504].includes(d?.error?.code))
    return { outcome: ctx.retry('PARCEL_SERVICE_UNAVAILABLE') }
  const p = parcel(d, id)
  if (!p) return { outcome: ctx.reject('INVALID_PARCEL_SERVICE_PARCEL') }
  return { p, data: d, doc, request, original_url: href }
}
function boundary(feature) {
  const rings = feature.geometry?.rings
  if (!Array.isArray(rings) || !rings.length) throw new InvalidEvidence('MISSING_GEOMETRY')
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring.some((pt) => !Array.isArray(pt) || !point(pt[0], pt[1])) ||
      ring[0][0] !== ring.at(-1)[0] ||
      ring[0][1] !== ring.at(-1)[1] ||
      new Set(ring.map((pt) => pt.join())).size < 3
    )
      throw new InvalidEvidence('INVALID_BOUNDARY')
  }
  const { x, y } = feature.centroid
  const outside = (axis, value) =>
    rings.every((ring) => ring.every((pt) => pt[axis] < value)) ||
    rings.every((ring) => ring.every((pt) => pt[axis] > value))
  if (outside(0, x) || outside(1, y)) throw new InvalidEvidence('CONFLICTING_CENTROID')
  // The schema cannot represent holes or multiple polygons as one ring.
  return rings.length === 1
    ? rings[0].map(([longitude, latitude]) => ({ longitude, latitude }))
    : null
}
export async function handler(ctx) {
  const evidence = read(ctx)
  if ('outcome' in evidence) return evidence.outcome
  const { p, data, doc, request, original_url } = evidence
  let site, location, property, polygon
  try {
    ;({ site, location, property } = facts(p, data))
    polygon = boundary(data.features[0])
  } catch (e) {
    if (e instanceof InvalidEvidence) return ctx.reject(e.code)
    throw e
  }
  const trace = (k, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', k], { entity, field })
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  async function emit(type, data, key = type) {
    await ctx.writeJson(key, data)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }

  trace('ParcelID', 'property', 'parcel_identifier')
  trace(property.property_type === 'Unit' ? 'LegalDescr' : 'ParcelID', 'property', 'property_type')
  if (property.property_legal_description_text)
    trace('LegalDescr', 'property', 'property_legal_description_text')
  for (const field of ['block', 'lot'])
    if (location[field]) trace('LegalDescr', 'location', field)
  for (const [coord, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcel', ['features', 0, 'centroid', coord], { entity: 'location', field })
  for (const [k, f] of [
    ['PropertyAd', 'street_number'],
    ['PropertyAd', 'street_name'],
    ['PropertyAd', 'route_number'],
    ['PropertyAd', 'street_pre_directional_text'],
    ['PropertyAd', 'street_post_directional_text'],
    ['PropertyAd', 'street_suffix_type'],
    ['PropertyAd', 'unit_identifier'],
    ['PropertyCi', 'city_name'],
    ['PropertySt', 'state_code'],
    ['PropertySt', 'country_code'],
    ['County', 'county_name'],
    ['PropertyZi', 'postal_code'],
    ['PropertyZi', 'plus_four_postal_code'],
  ])
    if (site[f]) trace(k, 'normalized_address', f)
  await ctx.writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', doc)
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'City of Baytown Parcels via Esri ArcGIS',
    original_url,
    file_format: null,
  })
  await link('property_has_file', 'property', 'file')
  trace('ParcelID', 'parcel', 'parcel_identifier')
  await emit('parcel', { parcel_identifier: p.ParcelID })
  await link('property_has_parcel', 'property', 'parcel')
  if (polygon) {
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', 0], {
      entity: 'geometry',
      field: 'polygon',
    })
    await emit('geometry', { polygon })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
}
