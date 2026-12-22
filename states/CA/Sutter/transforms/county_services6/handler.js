const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|NO SITUS|NO LOCATION|TO BE DETERMINED|INVALID|WITHHELD|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NO CITY|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+|PLACEHOLDER|NOT FOUND)\b/

const endpoint =
  'https://services6.arcgis.com/rHMUPKWdiOvdGXkw/arcgis/rest/services/Assessor_Parcels/FeatureServer/207/query'
function query(id) {
  if (typeof id !== 'string' || !/^(?!00-000-000|99-999-999)\d{2}-\d{3}-\d{3}$/.test(id))
    throw invalidSourceRecord;
  return {
    where: ["APN='" + id + "'"],
    outFields: ['*'],
    outSR: ['4326'],
    returnGeometry: ['true'],
    f: ['json'],
  }
}
function check(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const { attributes: a, geometry } = data.features[0]
  if (
    a.APN !== id ||
    a.PIN_FORMATTED !== '0' + a.APN + '-000' ||
    a.PIN !== a.PIN_FORMATTED.replaceAll('-', '')
  )
    throw invalidSourceRecord;
  const number = clean(a.SitusNumber),
    extension = clean(a.SitusNumberSuffix),
    pre = clean(a.SitusStreetPredirectional)
  const name = clean(a.SitusStreetName),
    type = clean(a.SitusStreetType),
    city = clean(a.SitusCityName),
    zip = clean(a.SitusZipCode)
  const unit = clean(a.SitusUnitNumber).replace(/^(?:(?:UNIT|STE|SUITE|APT|SPACE|SPC) |# ?)/, '')
  const suffix = 'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd Rdg St Ter Trl Way Xing Aly Plz Cv'
    .split(' ')
    .find((x) => x.toUpperCase() === type)
  if (
    !/^[1-9]\d{0,4}$/.test(number) ||
    number === '99999' ||
    (extension && !/^[A-Z]$/.test(extension)) ||
    (pre && !/^(N|S|W|E|NE|NW|SE|SW)$/.test(pre)) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /^\d+ /.test(name) ||
    /\b(?:BOX|APT|UNIT|STE|SUITE|BLDG|LOT|SPACE|SPC|PARCEL)\b/.test(name) ||
    (!suffix && (type || !/^(?:STATE )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name))) ||
    (clean(a.SitusUnitNumber) && !unit) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit) ||
        /^(?:0+|APT|UNIT|STE|SUITE|BLDG|LOT|SPACE|SPC)$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip && !/^95\d{3}(?:-\d{4})?$/.test(zip)) ||
    [name, city, unit].some((v) => invalid.test(v))
  )
    throw invalidSourceRecord;
  const site = {
    street_number: number + extension,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre || null,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    county_name: 'Sutter',
    state_code: 'CA',
    country_code: 'US',
    route_number: null,
  }
  if (a.AssessedAcreage != null && (!Number.isFinite(a.AssessedAcreage) || a.AssessedAcreage < 0))
    throw Error('Invalid assessed acreage')
  if (data.spatialReference?.wkid !== 4326 || data.geometryType !== 'esriGeometryPolygon')
    throw Error('Expected WGS84 boundary')
  const rings = geometry?.rings
  if (!Array.isArray(rings) || !rings.length) throw invalidSourceRecord;
  const polygon = rings.map((ring) => {
    if (ring.length < 4 || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)))
      throw invalidSourceRecord;
    return ring.map(([longitude, latitude]) => {
      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < 38.72 ||
        latitude > 39.32 ||
        longitude < -121.96 ||
        longitude > -121.37
      )
        throw invalidSourceRecord;
      return { longitude, latitude }
    })
  })

  return { a, site, polygon }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [c, ...extra] = input.captures.captures,
    req = c?.request,
    q = req?.multiValueQueryString
  const id = /^APN='(.*)'$/.exec(q?.where?.[0])?.[1]
  const expected = query(id)
  if (
    extra.length ||
    c.name !== 'parcel' ||
    c.path !== 'captures/parcel.json' ||
    c.type !== 'json' ||
    req.url !== endpoint ||
    req.method !== 'GET' ||
    Object.keys(req).length !== 3 ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k])) ||
    (input.parcel_id != null && input.parcel_id !== id) ||
    (input.parcel != null && input.parcel.parcel_identifier !== id)
  )
    throw invalidSourceRecord;
  const { a, site, polygon } = check(JSON.parse(await readCapture(c.name)), id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const request = 'source_http_request'
  await writeJson(request, req)
  await link('source_http_request_has_source_document', request, input.capture_documents.parcel)
  async function emit(name, fields, relation = name, origin = 'property') {
    await writeJson(name, fields)
    await link(name + '_has_source_http_request', name, request)
    if (name !== 'property') await link(origin + '_has_' + relation, origin, name)
  }
  await emit('property', {
    parcel_identifier: a.APN,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await emit('parcel', { parcel_identifier: a.APN })
  await emit('normalized_address', site, 'address')
  const loc = { lot: null, block: null, township: null, range: null, section: null }
  // Area centroid of a single WGS84 ring, translated to reduce cancellation.
  if (polygon.length === 1) {
    const ring = polygon[0],
      p = ring[0]
    let sum = 0,
      x = 0,
      y = 0
    for (let i = 1; i < ring.length; i++) {
      const ax = ring[i - 1].longitude - p.longitude,
        ay = ring[i - 1].latitude - p.latitude
      const bx = ring[i].longitude - p.longitude,
        by = ring[i].latitude - p.latitude
      const cross = ax * by - ay * bx
      sum += cross
      x += (ax + bx) * cross
      y += (ay + by) * cross
    }
    if (!sum) throw Error('Degenerate polygon')
    loc.longitude = p.longitude + x / (3 * sum)
    loc.latitude = p.latitude + y / (3 * sum)

    await emit('geometry', { polygon: ring }, 'geometry', 'parcel')
    await emit('location', loc)
  }
  if (a.AssessedAcreage > 0)
    await emit('lot', {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      landscaping_features: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
      lot_size_acre: a.AssessedAcreage,
      lot_area_sqft: Math.round(a.AssessedAcreage * 43560),
      view: null,
    })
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
