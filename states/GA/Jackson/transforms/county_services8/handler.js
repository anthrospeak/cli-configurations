const base =
  'https://services8.arcgis.com/bcbi4lYRFOsss0F5/arcgis/rest/services/jackson_baselayers/FeatureServer/'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const bad =
  /\b(?:VACANT|UNKNOWN|UNK|UNNAMED|UNASSIGNED|UNAVAILABLE|NONE|NO NAME|NO ADDRESS|NO STREET|TBD|NULL|N\/A|NA|NOT ASSIGNED|REDACTED|VARIOUS|MULTIPLE|TEST|PO BOX|P O BOX|UNDEFINED|NONAME|X+)\b/
const valid = (id) =>
  typeof id === 'string' &&
  /^\d{3}[A-Z0-9]{0,2} +\d{3}[A-Z0-9]{0,4}$/.test(id) &&
  id.lastIndexOf(' ') === 6 &&
  /[1-9]/.test(id)
function request(layer, where, extra = {}) {
  return {
    method: 'GET',
    url: base + layer + '/query',
    multiValueQueryString: {
      where: [where],
      outFields: ['*'],
      returnGeometry: [String(layer !== 14)],
      outSR: ['4326'],
      f: ['json'],
      ...extra,
    },
  }
}
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features
}
function parcel(data, id) {
  const rows = features(data),
    a = rows[0]?.attributes
  if (
    !valid(id) ||
    rows.length !== 1 ||
    a?.PARCEL_NO !== id ||
    a.tax_id !== id ||
    a.MAPID.trim() !== id.split(' ')[0] ||
    a.PIN.trim() !== id.slice(7) ||
    !Number.isInteger(a.HOUSE_NO) ||
    a.HOUSE_NO <= 0 ||
    /^9{5,}$/.test(a.HOUSE_NO) ||
    !clean(a.STREET_NAM) ||
    bad.test(clean(a.STREET_NAM)) ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw invalidSourceRecord;
  const rings = rows[0].geometry?.rings
  if (
    !rings?.length ||
    rings.some(
      (r) =>
        r.length < 4 ||
        r[0].join() !== r.at(-1).join() ||
        r.some(
          ([x, y]) =>
            !Number.isFinite(x) ||
            !Number.isFinite(y) ||
            x < -83.9 ||
            x > -83.29 ||
            y < 33.93 ||
            y > 34.33,
        ),
    )
  )
    throw invalidSourceRecord;
  return { a, rings }
}
// This service leaves Parcel_ID blank on Addressing. Scope the query to the
// returned parcel's bounds. Transform also checks the exact polygon and street.
function addressRequest({ a, rings }) {
  const points = rings.flat(),
    x = points.map((p) => p[0]),
    y = points.map((p) => p[1])
  return request(0, 'NUMBER_=' + a.HOUSE_NO, {
    geometryType: ['esriGeometryEnvelope'],
    inSR: ['4326'],
    geometry: [[Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)].join(',')],
    spatialRel: ['esriSpatialRelIntersects'],
  })
}
function zoning(data, id) {
  const rows = features(data)
  if (rows.length > 1 || rows.some((r) => r.attributes.TAX_ID !== id))
    throw invalidSourceRecord;
  return rows[0]?.attributes
}

function contains(rings, { x, y }) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw Error('Invalid GIS point')
  let inside = false
  for (const ring of rings)
    for (let i = 1; i < ring.length; i++) {
      const [x1, y1] = ring[i - 1],
        [x2, y2] = ring[i]
      if (y1 > y !== y2 > y && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1) inside = !inside
    }
  return inside
}
function road(line) {
  const words = clean(line).split(' ')
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = words.length > 2 && dir.test(words.at(-1)) ? words.pop() : null
  const pre = words.length > 2 && dir.test(words[0]) ? words.shift() : null
  const long = {
    ROAD: 'Rd',
    DRIVE: 'Dr',
    COURT: 'Ct',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    CIRCLE: 'Cir',
    AVENUE: 'Ave',
    STREET: 'St',
    PLACE: 'Pl',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    COVE: 'Cv',
    RIDGE: 'Rdg',
    TRACE: 'Trce',
    CROSSING: 'Xing',
    TERRACE: 'Ter',
    GROVE: 'Grv',
    CREEK: 'Crk',
  }
  const end = words.at(-1)
  const type =
    long[end] ||
    'Rd Dr Ct Ln Blvd Cir Ave St Pl Pkwy Trl Way Run Walk Loop Sq Path Ter Cv Rdg Trce Xing Crk Grv Pt Pass Bnd Gln Vw'
      .split(' ')
      .find((t) => t.toUpperCase() === end)
  if (type) words.pop()
  const name = words.join(' ')
  const route = /^(?:(?:US|GA) )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name)
  if (
    (!type && !route) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) ||
    bad.test(name) ||
    /\b(?:APT|UNIT|STE|BLDG|SUITE|LOT|TRLR)\b/.test(name)
  )
    throw invalidSourceRecord;
  return {
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: type || null,
    route_number: route?.[1] || null,
  }
}
function site({ a, rings }, data) {
  const address = {
    ...road(a.STREET_NAM),
    street_number: String(a.HOUSE_NO),
    unit_identifier: null,
    county_name: 'Jackson',
    state_code: 'GA',
    country_code: 'US',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
  }
  const rows = features(data)
  if (!rows.length) return { address }
  if (
    rows.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPoint' ||
    !contains(rings, rows[0].geometry)
  )
    throw invalidSourceRecord;
  const { attributes: b, geometry: p } = rows[0]
  const unit = clean(b.Unit)
  const parts = [b.PREFIX_DIRECTIONAL, b.PreType, b.StreetName, b.PostType, b.SUFFIX_DIRECTIONAL]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const full = [b.ADDRESS, unit].map(clean).filter(Boolean).join(' ')
  if (
    b.NUMBER_ !== a.HOUSE_NO ||
    (clean(b.Add_Number) && clean(b.Add_Number) !== String(a.HOUSE_NO)) ||
    (clean(b.FullAddNum) && clean(b.FullAddNum) !== String(a.HOUSE_NO)) ||
    (clean(b.FullAddr) && clean(b.FullAddr) !== full) ||
    (clean(b.St_Name) && clean(b.St_Name) !== clean(b.StreetName)) ||
    (clean(b.Country) && !/^US(A)?$/.test(clean(b.Country))) ||
    (clean(b.Post_Code4) && (!/^\d{4}$/.test(clean(b.Post_Code4)) || !clean(b.ZipCode))) ||
    clean(b.ROAD) !== parts ||
    clean(b.ADDRESS) !== b.NUMBER_ + ' ' + parts ||
    clean(b.FULL_ADDRESS) !== full ||
    JSON.stringify(road(parts)) !== JSON.stringify(road(a.STREET_NAM)) ||
    (clean(b.Parcel_ID) && b.Parcel_ID !== a.PARCEL_NO) ||
    (clean(b.State) && b.State !== 'GA') ||
    (clean(b.FIPS) && String(b.FIPS) !== '13157') ||
    (clean(b.County) && !/^JACKSON( COUNTY)?$/.test(clean(b.County))) ||
    [
      b.HouseSuffix,
      b.AddNum_Pre,
      b.AddNum_Suf,
      b.Building,
      b.Floor,
      b.Room,
      b.Seat,
      b.Addtl_Loc,
    ].some(clean) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || bad.test(unit) || /^0+$/.test(unit))) ||
    (clean(b.Post_Comm) && clean(b.Post_Comm) !== clean(b.PostalCity)) ||
    (clean(b.Post_Code) && clean(b.Post_Code) !== clean(b.ZipCode))
  )
    throw invalidSourceRecord;
  const city = clean(b.PostalCity),
    zip = clean(b.ZipCode)
  if (
    (city && (!/^[A-Z][A-Z .'-]+$/.test(city) || bad.test(city))) ||
    (zip && !/^3\d{4}$/.test(zip))
  )
    throw Error('Invalid site locality')
  address.city_name = city || null
  address.postal_code = zip || null
  address.unit_identifier = unit || null
  address.plus_four_postal_code = clean(b.Post_Code4) || null
  return { address, point: { latitude: p.y, longitude: p.x } }
}

async function mapPreparedRecord(ctx) {
  const captures = ctx.input.captures.captures
  if (captures.length !== 3) throw invalidSourceRecord;
  const get = (name) => captures.find((c) => c.name === name)
  const id = /^PARCEL_NO='([^']+)'$/.exec(
    get('parcel')?.request.multiValueQueryString?.where?.[0],
  )?.[1]
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  const source = (name) => 'source_http_request_' + name
  async function read(name, expected) {
    const req = get(name)?.request,
      q = req?.multiValueQueryString,
      want = expected.multiValueQueryString
    const doc = ctx.input.capture_documents?.[name]
    if (
      !doc ||
      !q ||
      req.method !== 'GET' ||
      req.url !== expected.url ||
      req.body != null ||
      req.json != null ||
      Object.keys(q).length !== Object.keys(want).length ||
      Object.keys(want).some((k) => JSON.stringify(q[k]) !== JSON.stringify(want[k]))
    )
      throw Error('Unexpected GIS request ' + name)
    await ctx.writeJson(source(name), req)
    await link('source_http_request_has_source_document', source(name), doc)
    return JSON.parse(await ctx.readCapture(name))
  }
  async function emit(type, value, from = 'parcel', key = type) {
    await ctx.writeJson(key, value)
    await link(type + '_has_source_http_request', key, source(from))
    return key
  }
  const record = parcel(await read('parcel', request(9, "PARCEL_NO='" + id + "'")), id)
  const { a, rings } = record
  const z = zoning(await read('zoning', request(14, "TAX_ID='" + id + "'")), id)
  const { address, point } = site(record, await read('situs', addressRequest(record)))
  const legal = a.LEGAL_DESC?.trim() || null
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  const use = {
    R: 'Residential',
    C: 'Commercial',
    I: 'Industrial',
    A: 'Agricultural',
    V: 'Conservation',
  }[clean(a.DIGCLASS)]
  if (use) property.property_usage_type = use
  const zone = clean(z?.ZONING)
  if (zone && !bad.test(zone) && /^[A-Z]+[-0-9A-Z.]*$/.test(zone)) property.zoning = zone
  const subdivision = /^LOT ([\dA-Z-]+)(?: BLK ([A-Z\d-]+))? (.+?) (?:S\/D|SUBD)(?: |$)/.exec(
    clean(legal),
  )
  const lot = /^LOT ([\dA-Z-]+)(?: BLK ([A-Z\d-]+))? /.exec(clean(legal))
  if (subdivision) property.subdivision = subdivision[3]
  else {
    const named = /^LOT [A-Z0-9-]+ (?:BLK [A-Z0-9-]+ )?([A-Z][A-Z '&-]+?)(?: UNIT [0-9]+)?$/.exec(
      clean(legal),
    )
    if (named && !/\b(?:TRACT|PLAT|ACRES|PB|PG|PART|BLK)\b/.test(named[1]))
      property.subdivision = named[1]
  }
  await emit('property', property)
  if (property.zoning) await link('property_has_source_http_request', 'property', source('zoning'))
  await link('property_has_parcel', 'property', await emit('parcel', { parcel_identifier: id }))
  await link('property_has_address', 'property', await emit('normalized_address', address))
  if (point) {
    await link('normalized_address_has_source_http_request', 'normalized_address', source('situs'))
    await link(
      'normalized_address_has_geometry',
      'normalized_address',
      await emit('geometry', point, 'situs', 'geometry_point'),
    )
  }
  if (rings.length === 1)
    await link(
      'parcel_has_geometry',
      'parcel',
      await emit('geometry', {
        polygon: rings[0].map(([longitude, latitude]) => ({ longitude, latitude })),
      }),
    )
  {
    await link(
      'property_has_location',
      'property',
      await emit('location', {
        ...point,
        lot: lot?.[1] || null,
        block: lot?.[2] || null,
        section: null,
        township: null,
        range: null,
      }),
    )
    if (point) await link('location_has_source_http_request', 'location', source('situs'))
  }
  if (Number.isFinite(a.TOTALACRES) && a.TOTALACRES > 0)
    await link(
      'property_has_lot',
      'property',
      await emit('lot', {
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
  const query = get('parcel').request.multiValueQueryString
  const original_url =
    base +
    '9/query?' +
    Object.entries(query)
      .map(
        ([k, v]) => k + '=' + encodeURIComponent(v[0]).replaceAll('*', '%2A').replace(/'/g, '%27'),
      )
      .join('&')
  await link(
    'property_has_file',
    'property',
    await emit('file', {
      name: 'Jackson County Georgia GIS parcel ' + id,
      original_url,
      file_format: null,
    }),
  )
  await owners(a, emit, link)
}

// LASTNAME is surname-first. Leave joint, fiduciary and continued names
// in the original record when the separate identities are unclear.
async function owners(a, emit, link) {
  const names = clean(a.LASTNAME).split(' & ')
  if (
    names.length > 2 ||
    (names.length > 1 && /\b(?:LLC|INC|LP|CORP|LTD)\b/.test(clean(a.LASTNAME)))
  )
    return
  const [name, second] = names
  if (
    !name ||
    bad.test(name) ||
    clean(a.ADDRESS1) ||
    /\b(?:ET AL|AND|HEIRS|TRUST|ESTATE OF|TRUSTEE|C\/O|JR|SR|III|II|IV)\b|&/.test(name)
  )
    return
  let owner, type
  if (/\b(?:LLC|INC|LP|CORP|LTD)\.?$/.test(name)) {
    type = 'company'
    owner = { name: a.LASTNAME.trim(), sunbiz_document_number: null }
  } else if (
    /^[A-Z][A-Z'-]+ [A-Z][A-Z'-]+(?: [A-Z][A-Z'-]*\.?)?$/.test(name) &&
    !/\b(?:BANK|COUNTY|CHURCH|CITY|PROPERTIES|HOLDINGS|COMPANY|ASSOCIATION|GROUP|INC|LLC|PARTNERSHIP|ESTATE|FAMILY|DEVELOPMENT)\b/.test(
      name,
    )
  ) {
    type = 'person'
    const [last_name, first_name, middle_name] = name
      .toLowerCase()
      .replace(/\b[a-z]/g, (m) => m.toUpperCase())
      .split(' ')
    owner = {
      last_name,
      first_name,
      middle_name: middle_name || null,
      prefix_name: null,
      suffix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    }
  } else return
  const keys = [await emit(type, owner)]
  // Only parse a second name when the record repeats the surname in full.
  if (
    type === 'person' &&
    second &&
    /^[A-Z][A-Z'-]+(?: [A-Z][A-Z'-]*)? [A-Z][A-Z'-]+$/.test(second) &&
    second.endsWith(' ' + owner.last_name.toUpperCase()) &&
    !bad.test(second)
  ) {
    const words = second
      .toLowerCase()
      .replace(/\b[a-z]/g, (m) => m.toUpperCase())
      .split(' ')
    words.pop()
    const other = { ...owner, first_name: words[0], middle_name: words[1] || null }
    if (other.first_name !== owner.first_name)
      keys.push(await emit('person', other, 'parcel', 'person_second'))
  }
  for (const key of keys) await link(type + '_has_property', key, 'property')
  const street = /^([1-9]\d*[A-Z]?) (.+)$/.exec(clean(a.ADDRESS2))
  const city = clean(a.CITY),
    zip = clean(a.ZIP)
  if (
    !street ||
    clean(a.ADDRESS3) ||
    !/^[A-Z][A-Z .'-]+$/.test(city) ||
    bad.test(city) ||
    clean(a.STATE) !== 'GA' ||
    !/^3\d{4}(?:-\d{4})?$/.test(zip)
  )
    return
  let parts
  try {
    parts = road(street[2])
  } catch {
    return
  }
  const mail = {
    ...parts,
    street_number: street[1],
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    country_code: 'US',
    state_code: 'GA',
    unit_identifier: null,
  }
  const key = await emit('normalized_address', mail, 'parcel', 'normalized_address_mail')
  for (const owner of keys) await link(type + '_has_mailing_address', owner, key)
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
