const url =
  'https://services1.arcgis.com/Ug5xGQbHsD8zuZzM/arcgis/rest/services/HoustonCoParcels_withOwner/FeatureServer/0/query'
const valid = (id) =>
  typeof id === 'string' && /^(?!000000    000000$)[A-Z0-9]{6}    \d{6}$/.test(id)
const query = (id) => ({
  where: ["PARCEL_NO='" + id + "'"],
  outFields: ['*'],
  outSR: ['4326'],
  returnGeometry: ['true'],
  f: ['json'],
})
function parcel(data, id) {
  const row = data.features?.[0],
    a = row?.attributes
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    a?.PARCEL_NO !== id ||
    a.STATE !== 'GA' ||
    typeof a.ADDRESS !== 'string' ||
    !/^[1-9]\d*[A-Z]? [A-Z0-9]/i.test(a.ADDRESS) ||
    !a.ParcelCity?.trim() ||
    !/^31\d{3}$/.test(a.ZIP_CODE)
  )
    throw invalidSourceRecord;
  const rings = row.geometry?.rings
  if (
    rings?.length !== 1 ||
    rings[0].length < 4 ||
    rings[0].some(([x, y]) => !(x >= -83.86 && x <= -83.48 && y >= 32.28 && y <= 32.7)) ||
    rings[0][0].join() !== rings[0].at(-1).join()
  )
    throw invalidSourceRecord;
  return { a, ring: rings[0] }
}
function supportedPlace(city, zip) {
  const codes = {
    'WARNER ROBINS': ['31088', '31093', '31098'],
    PERRY: ['31069'],
    BONAIRE: ['31005'],
    KATHLEEN: ['31047'],
    CENTERVILLE: ['31028', '31093'],
    BYRON: ['31008'],
    ELKO: ['31025'],
    HAWKINSVILLE: ['31036'],
    'FORT VALLEY': ['31030'],
  }
  const name = city.trim().toUpperCase()
  return Object.hasOwn(codes, name) && codes[name].includes(zip)
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  )
const suffix = (s) =>
  ({
    COVE: 'Cv',
    BEND: 'Bnd',
    TERRACE: 'Ter',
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
    (!type &&
      !/\b(?:POINTE|BROADWAY)$/.test(name) &&
      !/^(?:GA |US |GEORGIA )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
    route_number:
      /^(?:GA |US |GEORGIA )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  }
}

function siteOf(a) {
  if (!supportedPlace(a.city, a.zip) || a.state !== 'GA')
    throw Error('Missing or conflicting locality')
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street)
  if (
    /\b(?:NONE|N\/A|TBD|UNKNOWN|NULL|UNASSIGNED|PLACEHOLDER|NOT AVAILABLE|NOT FOUND|UNNAMED|REDACTED|PENDING)\b/.test(
      line + ' ' + clean(a.unit),
    )
  )
    throw invalidSourceRecord;
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  if (/\b(?:HWY|HIGHWAY|ROUTE) #/.test(line)) throw Error('Ambiguous highway or unit number')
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
    county_name: 'Houston',
  }
  return site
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
  const [c, ...extra] = ctx.input.captures.captures
  const req = c?.request,
    q = req?.multiValueQueryString
  const id = /^PARCEL_NO='([A-Z0-9 ]+)'$/.exec(q?.where?.[0])?.[1]
  const expected = query(id)
  if (
    !valid(id) ||
    extra.length ||
    c.name !== 'parcel' ||
    req.method !== 'GET' ||
    req.url !== url ||
    req.body != null ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    throw invalidSourceRecord;
  const { a, ring } = parcel(JSON.parse(ctx.readCaptureBytes(c.name).toString()), id)
  // The service appends a literal None in its empty suffix column. Keep a street
  // only if the remaining text already contains a type or numbered highway.
  const street = a.ADDRESS.replace(
    /^(\d+ (?:(?:HWY|HIGHWAY) \d+|[A-Z '-]+ (?:BEND|ROAD|DRIVE|STREET|LANE|COURT|WAY))) None$/,
    '$1',
  )
  const site = siteOf({ street, city: a.ParcelCity, zip: a.ZIP_CODE, state: a.STATE })
  const fields = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  if (a.ZONINGCODE && /^[A-Z][A-Z0-9-]{0,12}$/.test(a.ZONINGCODE) && !invalid.test(a.ZONINGCODE))
    fields.zoning = a.ZONINGCODE
  const { property, link, entity } = writer(ctx, c)
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27').replace(/\*/g, '%2A'),
      )
      .join('&')
  // LAT and LON are map labels. Compute a representative parcel location
  // from the returned WGS84 boundary, checking that it is inside the lot.
  const [ox, oy] = ring[0]
  let area = 0,
    mx = 0,
    my = 0
  for (let i = 1; i < ring.length; i++) {
    const x = ring[i - 1][0] - ox,
      y = ring[i - 1][1] - oy,
      u = ring[i][0] - ox,
      v = ring[i][1] - oy
    const cross = x * v - u * y
    area += cross
    mx += (x + u) * cross
    my += (y + v) * cross
  }
  const longitude = ox + mx / (3 * area),
    latitude = oy + my / (3 * area)
  let inside = false
  for (let i = 1; i < ring.length; i++) {
    const [x, y] = ring[i - 1],
      [u, v] = ring[i]
    if (y > latitude !== v > latitude && longitude < x + ((u - x) * (latitude - y)) / (v - y))
      inside = !inside
  }
  if (!inside) throw Error('Unsupported parcel centroid')
  const location = {
    latitude,
    longitude,
    lot: null,
    block: null,
    section: null,
    township: null,
    range: null,
  }
  await property(fields, site, location, 'Houston County Parcels — ' + a.PIN, href)
  await link('property_has_parcel', 'property', await entity('parcel', { parcel_identifier: id }))
  await link(
    'parcel_has_geometry',
    'parcel',
    await entity('geometry', {
      polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })),
    }),
  )
  if (a.TOTALACRES != null && a.TOTALACRES !== 0) {
    if (!Number.isFinite(a.TOTALACRES) || a.TOTALACRES < 0) throw Error('Invalid acreage')
    await link(
      'property_has_lot',
      'property',
      await entity('lot', {
        lot_size_acre: a.TOTALACRES,
        lot_area_sqft: Math.round(a.TOTALACRES * 43560),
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
  }
  // LASTNAME stores owner display names in surname-first order.
  const owner = clean(a.LASTNAME)
  if (
    !owner ||
    invalid.test(owner) ||
    /\b(?:AND|ET AL|TRUST|ESTATE|HEIRS|C\/O|OR)\b|[&/]/.test(owner)
  )
    return
  if (/\b(?:LLC|INC|LTD|CORP|LP)\.?$/.test(owner)) {
    await link(
      'company_has_property',
      await entity('company', { name: owner, sunbiz_document_number: null }),
      'property',
    )
  } else {
    const parts = owner.split(' ')
    const suffix = /^(?:JR|SR|II|III|IV)$/.test(parts.at(-1)) ? parts.pop() : null
    if (
      parts.length < 2 ||
      parts.length > 3 ||
      !parts.every((x) => /^[A-Z]+(?:[-'][A-Z]+)*$/.test(x)) ||
      /\b(?:BANK|INC|LLC|CORP|CITY|CHURCH|COUNTY|STATE|CO|COMPANY|PROPERTIES|INVESTMENTS|HOMES|REALTY|ASSOCIATES|TRUSTEE|FOUNDATION|GROUP|HOLDINGS|LAND)\b/.test(
        owner,
      )
    )
      return
    const suffix_name = { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix
    const [last_name, first_name, middle_name = null] = parts.map((s) =>
      s.toLowerCase().replace(/(^|[-'])[a-z]/g, (x) => x.toUpperCase()),
    )
    await link(
      'person_has_property',
      await entity('person', {
        first_name,
        middle_name,
        last_name,
        suffix_name,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      }),
      'property',
    )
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
