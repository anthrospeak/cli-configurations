const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const parcelPattern = /^(?!00000\.0000$)\d{5}\.\d{4}$/
function validId(id) {
  if (typeof id !== 'string' || !parcelPattern.test(id) || !/[1-9]/.test(id))
    throw invalidSourceRecord;
  return id
}
function site(street, city, zip, sub) {
  if ([street, city, zip, sub].some((v) => v != null && typeof v !== 'string'))
    throw invalidSourceRecord;
  const line = clean(street).toUpperCase(),
    town = clean(city).toUpperCase(),
    postal = clean(zip)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '.-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PLZ|PATH|PASS|PT|SQ|ALY|VW|CV|WALK|RDG|HL)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE |SPC )([A-Z0-9-]+))?$/.exec(
      line,
    )
  const other = clean(sub)
    .toUpperCase()
    .replace(/^(?:# ?|UNIT |APT |STE |SUITE |SPC )/, '')
  const unit = m?.[6] || other
  if (
    !m ||
    /^9{4,}$/.test(m[1]) ||
    /\b(?:BLDG|LOT|UNDETERMINED|ADDRESS UNKNOWN|NOT ASSIGNED|NO STREET|UNADDRESSED|UNDEFINED)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|APT|UNIT|SUITE|STE|SPC|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(?:UNKNOWN|NONE|NULL|NA|N A|UNK|TBD|UNASSIGNED|UNAVAILABLE|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNNAMED|UNNUMBERED|NO NAME|MULTIPLE|VACANT|WITHHELD|REDACTED|INVALID|XXX+|PENDING)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    (other && other !== unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (town && !/^[A-Z][A-Z '.-]*$/.test(town)) ||
    (postal && !/^99\d{3}(?:-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Spokane',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
    route_number: null,
  }
}
// WaTech Current Parcels. COUNTY_NM uses the coded domain 63 = Spokane.
const url =
  'https://services.arcgis.com/jsIt88o09Q0r1j8h/ArcGIS/rest/services/Current_Parcels/FeatureServer/0/query'
function query(id) {
  return {
    where: ["FIPS_NR='063' AND PARCEL_ID_NR='063-" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(a, id) {
  if (
    !['SITUS_ADDRESS', 'SITUS_CITY_NM', 'SITUS_ZIP_NR', 'SUB_ADDRESS'].every(
      (k) => Object.hasOwn(a, k),
    ) ||
    a.FIPS_NR !== '063' ||
    a.COUNTY_NM !== '63' ||
    a.PARCEL_ID_NR !== '063-' + id ||
    a.ORIG_PARCEL_ID !== id ||
    (a.DATA_LINK &&
      a.DATA_LINK !==
        'https://cp.spokanecounty.org/SCOUT/propertyinformation/Summary.aspx?PID=' +
          id)
  )
    throw invalidSourceRecord;
  return site(a.SITUS_ADDRESS, a.SITUS_CITY_NM, a.SITUS_ZIP_NR, a.SUB_ADDRESS)
}
function record(data, id) {
  validId(id)
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  const site = parcel(a, id)
  // Distinct polygons can repeat one parcel. Require agreement on every parcel field.
  const ids = new Set(),
    shapes = new Set()
  for (const feature of data.features) {
    const row = feature.attributes
    const keys = [
      'FIPS_NR',
      'COUNTY_NM',
      'PARCEL_ID_NR',
      'ORIG_PARCEL_ID',
      'SITUS_ADDRESS',
      'SUB_ADDRESS',
      'SITUS_CITY_NM',
      'SITUS_ZIP_NR',
      'LANDUSE_CD',
      'ORIG_LANDUSE_CD',
      'VALUE_LAND',
      'VALUE_BLDG',
      'DATA_LINK',
    ]
    if (
      keys.some((k) => row[k] !== a[k]) ||
      !Number.isInteger(row.OBJECTID) ||
      ids.has(row.OBJECTID)
    )
      throw invalidSourceRecord;
    ids.add(row.OBJECTID)
    const shape = JSON.stringify(feature.geometry?.rings)
    if (!shape || shapes.has(shape))
      throw Error('Missing or duplicated parcel geometry')
    shapes.add(shape)
  }
  return { a, site }
}
function evidence(input, id) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const q = req?.multiValueQueryString,
    expected = query(id)
  if (
    captures.length !== 1 ||
    captures[0].name !== 'account' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]),
    )
  )
    throw invalidSourceRecord;
  const encoded = Object.entries(expected)
    .map(
      ([name, [value]]) =>
        name +
        '=' +
        encodeURIComponent(value).replaceAll("'", '%27').replaceAll('%20', '+'),
    )
    .join('&')
  if (input.captures.sourceUrl !== url + '?' + encoded)
    throw invalidSourceRecord;
  return req
}
function writers({ input, writeJson, writeRelationship }, req) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  async function base(property, site, label) {
    await writeJson('source_http_request', req)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.account,
    )
    await emit('property', property)
    await emit('normalized_address', site)
    await link('property_has_address', 'property', 'normalized_address')
    await emit('file', {
      name: label + ' ' + property.parcel_identifier,
      original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
    })
    await link('property_has_file', 'property', 'file')
  }
  return { base, link, emit }
}
async function location(data, emit, link) {
  // Multi-feature parcels have no single published point. Weight the
  // service's component centers by their published native polygon areas.
  let weight = 0,
    lon = 0,
    lat = 0
  for (const { attributes, centroid } of data.features) {
    const area = attributes.Shape__Area
    if (
      !Number.isFinite(area) ||
      area <= 0 ||
      !(
        centroid?.x > -118.1 &&
        centroid.x < -117.0 &&
        centroid.y > 47 &&
        centroid.y < 48.1
      )
    )
      throw invalidSourceRecord;
    weight += area
    lon += centroid.x * area
    lat += centroid.y * area
  }
  const { x, y } =
    data.features.length === 1
      ? data.features[0].centroid
      : { x: lon / weight, y: lat / weight }
  if (
    data.spatialReference?.wkid !== 4326 ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x <= -118.1 ||
    x >= -117.0 ||
    y <= 47 ||
    y >= 48
  )
    throw Error('Missing or invalid Spokane centroid')

  await emit('location', {
    longitude: x,
    latitude: y,
    section: null,
    township: null,
    range: null,
    block: null,
    lot: null,
  })
  await link('property_has_location', 'property', 'location')
}
async function boundary(data, emit, link) {
  for (const [i, feature] of data.features.entries()) {
    const rings = feature.geometry?.rings
    // Only a simple polygon can be represented without dropping holes or islands.
    if (!rings || rings.length !== 1)
      throw invalidSourceRecord;
    const polygon = rings[0].map(([longitude, latitude]) => ({
      longitude,
      latitude,
    }))
    if (
      data.spatialReference?.wkid !== 4326 ||
      polygon.length < 4 ||
      JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1)) ||
      polygon.some(
        (p) =>
          !(
            p.latitude > 47 &&
            p.latitude < 48.1 &&
            p.longitude > -118.1 &&
            p.longitude < -117.0
          ),
      )
    )
      throw invalidSourceRecord;
    const key = 'geometry_' + (i + 1)
    await emit('geometry', { polygon }, key)
    await link('parcel_has_geometry', 'parcel', key)
  }
}
async function mapPreparedRecord(ctx) {
  const data = JSON.parse(await ctx.readCapture('account'))
  const id = data.features?.[0]?.attributes?.ORIG_PARCEL_ID
  const { a, site } = record(data, id)
  const { base, link, emit } = writers(ctx, evidence(ctx.input, id))
  const property = {
    parcel_identifier: a.ORIG_PARCEL_ID,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if ([11, 12, 13, 14, 15, 18, 19].includes(a.LANDUSE_CD))
    property.property_usage_type = 'Residential'
  if ([53, 59].includes(a.LANDUSE_CD))
    property.property_usage_type = 'Commercial'

  await base(property, site, 'Washington State Current Parcels')
  await emit('parcel', { parcel_identifier: a.ORIG_PARCEL_ID })
  await link('property_has_parcel', 'property', 'parcel')
  await location(data, emit, link)
  await boundary(data, emit, link)
  if (a.DATA_LINK) {
    await emit(
      'file',
      {
        name: 'Spokane County property information',
        original_url: a.DATA_LINK,
      },
      'file_assessor',
    )
    await link('property_has_file', 'property', 'file_assessor')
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
