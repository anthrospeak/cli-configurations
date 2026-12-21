const base =
  'https://services8.arcgis.com/7YXQzPPGs9Uc4qKl/arcgis/rest/services/Paulding_Map_Auto_Updated_WFL3/FeatureServer/'
const gpin = /^\d{3}\.\d\.\d\.\d{3}\.\d{4}$/
const account = /^[1-9]\d{0,8}$/
function selection(id) {
  if (typeof id !== 'string' || !/[1-9]/.test(id))
    throw invalidSourceRecord;
  if (gpin.test(id)) return "GPIN='" + id + "'"
  if (account.test(id)) return 'APIN=' + id
  throw Error('Invalid parcel number')
}
function one(data, type) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometry' + type ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  return data.features[0]
}
function parcel(data, id) {
  const { attributes: p, geometry } = one(data, 'Polygon')
  if (
    !Number.isSafeInteger(p.APIN) ||
    p.APIN <= 0 ||
    typeof p.GPIN !== 'string' ||
    !gpin.test(p.GPIN) ||
    (gpin.test(id) ? p.GPIN : String(p.APIN)) !== id
  )
    throw invalidSourceRecord;
  const ring = geometry?.rings?.[0]
  if (
    geometry?.rings?.length !== 1 ||
    ring.length < 4 ||
    ring.some(
      ([x, y]) =>
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        x < -85.2 ||
        x > -84.4 ||
        y < 33.6 ||
        y > 34.3,
    ) ||
    ring[0].join() !== ring.at(-1).join()
  )
    throw invalidSourceRecord;
  return { p, ring }
}
// Query the county map's address points strictly within this parcel footprint.
// No filtering by address type or status that might hide other candidates.
function within(ring) {
  return (
    'outFields=*&returnGeometry=true&outSR=4326&inSR=4326&f=json&geometryType=esriGeometryPolygon&spatialRel=esriSpatialRelIntersects&geometry=' +
    encodeURIComponent(JSON.stringify({ rings: [ring] }))
  )
}
function inside(ring, x, y) {
  let hit = false
  for (let i = 1; i < ring.length; i++) {
    const [u, v] = ring[i - 1],
      [a, b] = ring[i]
    const t = Math.max(
      0,
      Math.min(1, ((x - u) * (a - u) + (y - v) * (b - v)) / ((a - u) ** 2 + (b - v) ** 2 || 1)),
    )
    if (Math.hypot(x - u - t * (a - u), y - v - t * (b - v)) < 1e-7) return false
    if (v > y !== b > y && x < u + ((a - u) * (y - v)) / (b - v)) hit = !hit
  }
  return hit
}
const clean = (v) =>
  String(v ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
const missing =
  /\b(?:UNASSIGNED|UNK|UNKNOWN|UNAVAILABLE|UNNAMED|UNDEFINED|PENDING|VACANT|NONE|TBD|NULL|REDACTED|NO ADDRESS|NO NAME|NOT ASSIGNED|NOT AVAILABLE|UNINCORPORATED|N\/A|NA|TEST|MULTIPLE|VARIOUS|PO BOX|P O BOX)\b/
function site(data, ring) {
  const { attributes: a, geometry } = one(data, 'Point')
  const { x, y } = geometry
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !inside(ring, x, y) ||
    !inside(ring, Number(a.Longitude), Number(a.Latitude)) ||
    Math.abs(x - Number(a.Longitude)) > 0.00002 ||
    Math.abs(y - Number(a.Latitude)) > 0.00002
  )
    throw invalidSourceRecord;
  const [num, pre, prefix, name, suffix, post, unitType, unit, city, zip] = [
    a.StructureNumber,
    a.DirectionalPrefix,
    a.PrefixType,
    a.StreetName,
    a.StreetType,
    a.DirectionalSuffix,
    a.SubaddressType,
    a.Subaddress,
    a.City,
    a.ZipCode,
  ].map(clean)
  const street = [pre, prefix, name, suffix, post].filter(Boolean).join(' ')
  const dir = /^(?:N|S|E|W|NE|SE|NW|SW)?$/
  if (
    !a.AddressPointID ||
    !a.AddressID ||
    a.TemporaryAddress !== 'N' ||
    !/^([1-9]\d{0,5})$/.test(num) ||
    /^9{5,}$/.test(num) ||
    !name ||
    !/[A-Z]/.test(name) ||
    !/[A-Z]/.test(city) ||
    !/^[A-Z '-]+$/.test(city) ||
    !/^3\d{4}$/.test(zip) ||
    !dir.test(pre) ||
    !dir.test(post) ||
    !/^[A-Z0-9 .'-]+$/.test(street) ||
    !/^([A-Z]{2,6})?$/.test(suffix) ||
    missing.test([street, unit, city].join(' ')) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG)\b/.test(street) ||
    (unitType && !unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    clean(a.ConcatenatedStreetName) !== street ||
    clean(a.Address) !== [num, street, unitType, unit].filter(Boolean).join(' ') ||
    (clean(a.E911Address) &&
      clean(a.E911Address) !== [street, num, unitType, unit].filter(Boolean).join(' '))
  )
    throw invalidSourceRecord;
  const address = {
    country_code: 'US',
    state_code: 'GA',
    county_name: 'Paulding',
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    route_number: null,
    street_number: num,
    street_name: [prefix, name].filter(Boolean).join(' '),
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null,
  }
  return { a, address, coords: { longitude: x, latitude: y } }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures.find((c) => c.name === 'parcel')?.request,
    addr = captures.find((c) => c.name === 'situs')?.request
  const q = req?.multiValueQueryString,
    where = q?.where?.[0]
  const id = /^GPIN='([^']+)'$/.exec(where)?.[1] ?? /^APIN=(\d+)$/.exec(where)?.[1]
  if (
    captures.length !== 2 ||
    req?.url !== base + '25/query' ||
    req.method !== 'GET' ||
    !id ||
    selection(id) !== where ||
    q.where.length !== 1 ||
    q.f?.join() !== 'json' ||
    q.outFields?.join() !== '*' ||
    q.outSR?.join() !== '4326' ||
    q.returnGeometry?.join() !== 'true' ||
    Object.keys(q).length !== 5 ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  const { p, ring } = parcel(JSON.parse(readCaptureBytes('parcel').toString()), id)
  if (
    addr?.url !== base + '2/query' ||
    addr.method !== 'POST' ||
    addr.body !== within(ring) ||
    Object.keys(addr.multiValueQueryString ?? {}).length
  )
    throw invalidSourceRecord;
  const { a, address, coords } = site(JSON.parse(readCaptureBytes('situs').toString()), ring)
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const boundary = 'source_http_request_parcel',
    point = 'source_http_request_situs'
  for (const c of captures) {
    const key = 'source_http_request_' + c.name
    await writeJson(key, c.request)
    await link('source_http_request_has_source_document', key, input.capture_documents[c.name])
  }
  async function entity(type, value, sources, name = type) {
    await writeJson(name, value)
    for (const source of sources) await link(type + '_has_source_http_request', name, source)
  }
  const parcel_identifier = gpin.test(id) ? p.GPIN : String(p.APIN)
  const property = {
    parcel_identifier,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (a.AddressType === 'Residence') property.property_usage_type = 'Residential'
  if (clean(a.Subdivision) && !missing.test(clean(a.Subdivision)))
    property.subdivision = a.Subdivision.trim()
  await entity('property', property, [boundary, point])
  await entity('parcel', { parcel_identifier }, [boundary])
  await link('property_has_parcel', 'property', 'parcel')
  await entity('normalized_address', address, [point])
  await link('property_has_address', 'property', 'normalized_address')
  await entity('geometry', coords, [point], 'geometry_point')
  await link('normalized_address_has_geometry', 'normalized_address', 'geometry_point')
  await entity(
    'geometry',
    { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) },
    [boundary],
    'geometry_parcel',
  )
  await link('parcel_has_geometry', 'parcel', 'geometry_parcel')
  const lot = clean(p.SubdivLotNum)
  await entity(
    'location',
    {
      ...coords,
      lot: lot && !missing.test(lot) && !/^0+$/.test(lot) ? lot : null,
      section: null,
      township: null,
      range: null,
      block: null,
    },
    [boundary, point],
  )
  await link('property_has_location', 'property', 'location')
  // Prefer deeded acres. Shape__Area is projected Web Mercator area.
  const acres = p.DeedAc > 0 ? p.DeedAc : p.CalcAc
  if (Number.isFinite(acres) && acres > 0) {
    await entity(
      'lot',
      {
        lot_size_acre: acres,
        lot_area_sqft: Math.round(acres * 43560),
        lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
      },
      [boundary],
    )
    await link('property_has_lot', 'property', 'lot')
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
