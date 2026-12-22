const url =
  'https://services1.arcgis.com/3t0UAc8xSMWWaD2c/arcgis/rest/services/parcel_owner_public/FeatureServer/0/query'
const clean = (x) => x?.trim().replace(/\s+/g, ' ') || null
const directions = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  NORTHEAST: 'NE',
  NORTHWEST: 'NW',
  SOUTHEAST: 'SE',
  SOUTHWEST: 'SW',
}
function direction(word) {
  return (
    directions[word] || (/^(N|S|E|W|NW|NE|SE|SW)$/.test(word) ? word : null)
  )
}
const suffixes = {
  AVENUE: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  COVE: 'Cv',
  CROSSING: 'Xing',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  LOOP: 'Loop',
  PARK: 'Park',
  PARKWAY: 'Pkwy',
  PATH: 'Path',
  PLACE: 'Pl',
  POINT: 'Pt',
  RIDGE: 'Rdg',
  ROAD: 'Rd',
  RUN: 'Run',
  STREET: 'St',
  TERRACE: 'Ter',
  TRACE: 'Trce',
  TRAIL: 'Trl',
  VIEW: 'Vw',
  WAY: 'Way',
  CREEK: 'Crk',
  BEND: 'Bnd',
  PASS: 'Pass',
  WALK: 'Walk',
  LANDING: 'Lndg',
  GLEN: 'Gln',
  SQUARE: 'Sq',
  GROVE: 'Grv',
  HILLS: 'Hls',
  OVERLOOK: null,
}
function pin(id) {
  if (
    typeof id !== 'string' ||
    !/^[A-Z0-9][A-Z0-9 ]{4,18}[A-Z0-9]$/.test(id) ||
    !/[1-9]/.test(id)
  )
    throw invalidSourceRecord;
  return id
}
function address(line, city, zip, unit, direct) {
  const invalid =
    /\b(UNKNOWN|UNK|NULL|NONE|TBD|NA|NO ADDRESS|NOT ASSIGNED|UNASSIGNED|UNNAMED|VACANT|REDACTED|WITHHELD|EXEMPT|PO BOX|P O BOX|UNAVAILABLE|CONFIDENTIAL)\b/
  if (
    !line ||
    !city ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    !/^30\d{3}$/.test(zip) ||
    invalid.test([line, city, unit].join(' '))
  )
    throw invalidSourceRecord;
  const words = line.split(' '),
    number = words.shift()
  let post = direction(words[words.length - 1])
  if (post) words.pop()
  if (direct && (!direction(direct) || direction(direct) !== post))
    throw Error('Site direction conflict')
  const last = words[words.length - 1]
  const suffix =
    suffixes[last] ||
    Object.values(suffixes).find((x) => x?.toUpperCase() === last) ||
    null
  if (suffix && words.length > 1) words.pop()
  else if (last !== 'OVERLOOK') throw Error('Unrecognized street ending')
  const pre = words.length > 1 ? direction(words[0]) : null
  if (pre) words.shift()
  const name = words.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/^[A-Z0-9 .'-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(APT|UNIT|STE|SUITE|BLDG|LOT|N|E|S|W|NE|NW|SE|SW)\b/.test(name) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
        /^(0+|APT|STE|UNIT|SUITE)$/.test(unit)))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'GA',
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}
function parcel(body, id) {
  if (
    body.error ||
    body.exceededTransferLimit ||
    !Array.isArray(body.features) ||
    body.features.length !== 1
  )
    throw invalidSourceRecord;
  const { attributes: a, geometry } = body.features[0]
  if (a.PIN !== pin(id) || a.NO_RELEASE !== 0)
    throw invalidSourceRecord;
  const site = address(
    clean(a.SITE_LOCATION),
    clean(a.SITE_CITY),
    clean(a.ZIP),
    clean(a.SITE_UNIT),
    clean(a.SITE_DIRECT),
  )
  const rings = geometry?.rings
  if (
    body.geometryType !== 'esriGeometryPolygon' ||
    body.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length
  )
    throw invalidSourceRecord;
  for (const ring of rings) {
    if (
      ring.length < 4 ||
      ring[0].join() !== ring[ring.length - 1].join() ||
      ring.some(
        ([x, y]) =>
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x <= -84.2 ||
          x >= -83.5 ||
          y <= 34 ||
          y >= 34.7,
      )
    )
      throw invalidSourceRecord;
  }
  return { a, site: { ...site, county_name: 'Hall' }, rings }
}
// A representative parcel point, not a building or entrance coordinate.
// Intersect the middle latitude with every ring and use the widest inside span.
function parcelPoint(rings) {
  let min = 90,
    max = -90
  for (const ring of rings)
    for (const [, y] of ring) {
      min = Math.min(min, y)
      max = Math.max(max, y)
    }
  const latitude = (min + max) / 2
  const hits = []
  for (const ring of rings)
    for (let i = 1; i < ring.length; i++) {
      const [x, y] = ring[i - 1],
        [u, v] = ring[i]
      if (y > latitude !== v > latitude)
        hits.push(x + ((u - x) * (latitude - y)) / (v - y))
    }
  hits.sort((a, b) => a - b)
  let width = 0,
    longitude
  for (let i = 1; i < hits.length; i += 2) {
    if (hits[i] - hits[i - 1] > width) {
      width = hits[i] - hits[i - 1]
      longitude = (hits[i] + hits[i - 1]) / 2
    }
  }
  if (!width || hits.length % 2)
    throw Error('Cannot locate parcel within polygon')
  return { latitude, longitude }
}
function owner(a) {
  const last = clean(a.OWNER_LASTNAME),
    first = clean(a.OWNER_FIRSTNAME),
    middle = clean(a.OWNER_MIDDLE)
  if (
    !last ||
    clean(a.OWNER) !== [last + ',', first, middle].filter(Boolean).join(' ') ||
    /\b(REDACTED|UNKNOWN|NONE|UNAVAILABLE|ESTATE|HEIRS|ET AL|TRUSTEE|ET UX)\b/.test(
      last,
    )
  )
    return
  if (
    !first &&
    !middle &&
    /\b(?:LLC|L L C|INC|LTD|CORP|COMPANY|ASSOCIATION|LP|LLP)\.?$/.test(last)
  )
    return ['company', { name: last, sunbiz_document_number: null }]
  const surname =
    /^([A-Z]{2,}(?:[-'][A-Z]+)*)(?:, (JR|SR|II|III|IV)\.?)?$/.exec(last)
  const names = first?.split(' ')
  if (
    !names ||
    names.length > 2 ||
    (names.length === 2 &&
      (middle ||
        !/^[A-Z]+$/.test(names[1]) ||
        /^(AND|OR|ET|JR|SR|II|III|IV)$/.test(names[1]))) ||
    !surname ||
    !/^[A-Z]{2,}(?:[-'][A-Z]+)*$/.test(names[0]) ||
    (middle && !/^[A-Z]$/.test(middle))
  )
    return
  const title = (x) =>
    x.toLowerCase().replace(/(^|[ '-])[a-z]/g, (c) => c.toUpperCase())
  return [
    'person',
    {
      first_name: title(names[1]?.length > 1 ? first : names[0]),
      middle_name: middle || (names[1]?.length === 1 ? names[1] : null),
      last_name: title(surname[1]),
      birth_date: null,
      prefix_name: null,
      suffix_name: { JR: 'Jr.', SR: 'Sr.' }[surname[2]] || surname[2] || null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
function mailing(a) {
  // MAILADR1 can be a second addressee. Never treat it as another owner.
  let street = clean(a.MAILADR2)
  const line3 = clean(a.MAILADR3)
  const unit = line3?.match(/^(?:SUITE|APT|STE|UNIT|#) *([A-Z0-9-]+)$/)
  const zip = clean(a.MAILZIP)?.match(/^(30\d{3})(?:-(\d{4}))?$/)
  if (!street || !zip || a.MAILSTATE !== 'GA' || (line3 && !unit)) return
  street = street.replace(/[.,]/g, '')
  try {
    const mail = address(
      street,
      clean(a.MAILCITY),
      zip[1],
      unit?.[1] || null,
      null,
    )
    return { ...mail, plus_four_postal_code: zip[2] || null }
  } catch {
    return
  }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures,
    req = caps[0]?.request,
    q = req?.multiValueQueryString
  if (
    caps.length !== 1 ||
    caps[0].name !== 'parcel' ||
    req?.url !== url ||
    req.method !== 'GET' ||
    q?.where?.length !== 1
  )
    throw invalidSourceRecord;
  const id = pin(/^PIN='([^']+)'$/.exec(q.where[0])?.[1])
  if (
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const { a, site, rings } = parcel(JSON.parse(await readCapture('parcel')), id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = 'source_http_request_parcel'
  await writeJson(source, req)
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents.parcel,
  )
  async function emit(type, data, key = type) {
    await writeJson(key, data)
    await link(type + '_has_source_http_request', key, source)
  }
  const legal = clean(a.LEGAL_DESC),
    subdivision = clean(a.SUBD_NAME)
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (subdivision) property.subdivision = subdivision
  const usage = clean(a.DIGCLASS_DESC)
  if (
    ['Residential', 'Commercial', 'Industrial', 'Agricultural'].includes(usage)
  )
    property.property_usage_type = usage
  await emit('property', property)
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  if (rings.length === 1) {
    await emit('geometry', {
      polygon: rings[0].map(([longitude, latitude]) => ({
        longitude,
        latitude,
      })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const lotNumbers = [
    ...(legal || '').matchAll(/\b(?:LOT|LT)\s+(\d+[A-Z]?(?:-\d+)?)(?=\s|,|$)/g),
  ]
  const printed = clean(a.SUBD_LOT)
  const single =
    lotNumbers.length === 1 && !/\b(?:PT|PART|AND|LOTS|LTS)\b|&/.test(legal)
      ? lotNumbers[0][1]
      : null
  if (printed && single && printed !== single)
    throw Error('Conflicting subdivision lot')
  await emit('location', {
    ...parcelPoint(rings),
    lot: printed || single,
    block: clean(/\b(?:BLK|BLOCK)\s+([A-Z0-9]+)\b/.exec(legal)?.[1]),
    township: null,
    range: null,
    section: null,
  })
  await link('property_has_location', 'property', 'location')
  // A deed area and a calculated GIS area are different measurements.
  const acres = a.DEED_ACRE > 0 ? a.DEED_ACRE : a.CALC_ACRE
  if (Number.isFinite(acres) && acres > 0) {
    await emit('lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type:
        acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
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
    })
    await link('property_has_lot', 'property', 'lot')
  }
  const party = owner(a)
  if (party) {
    const [type, data] = party
    await emit(type, data)
    await link(type + '_has_property', type, 'property')
    const mail = mailing(a)
    if (mail) {
      await emit('normalized_address', mail, 'normalized_address_mail')
      await link(type + '_has_mailing_address', type, 'normalized_address_mail')
    }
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
