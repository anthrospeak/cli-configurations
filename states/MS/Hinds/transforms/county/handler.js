// Hinds County parcel polygons joined to assessment records. Both
// formatted parcel keys must agree exactly. Never select owner fields.
const fields = [
  'PARCEL_F',
  'parcel_f_1',
  'loc_num',
  'loc_ns',
  'loc_alpha',
  'loc_apt',
  'bm_year',
  'acres_gis',
  'tv_land',
  'tv_imp',
  'ass_land',
  'ass_imp',
  'sales_date',
]
const pin = (id) =>
  typeof id === 'string' &&
  id.length <= 64 &&
  /^[0-9]+(?:-[0-9A-Z]+)+$/.test(id)
function request(id) {
  return {
    url: 'https://services3.arcgis.com/vv3YkTdKe8qzmf0Z/arcgis/rest/services/Hinds_Service/FeatureServer/1/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["PARCEL_F='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
      returnCentroid: ['true'],
      outSR: ['4326'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
function exact(d, id) {
  const a = d?.features?.[0]?.attributes
  return (
    !d?.error &&
    !d?.exceededTransferLimit &&
    Array.isArray(d?.features) &&
    d.features.length === 1 &&
    a?.PARCEL_F === id &&
    a.parcel_f_1 === id &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  )
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0]).replace(/%20/g, '+').replace(/'/g, '%27'),
      )
      .join('&')
  )
}
function matches(req, id) {
  const expected = request(id),
    q = req?.multiValueQueryString,
    fields = expected.multiValueQueryString
  return (
    req?.method === 'GET' &&
    req.url === expected.url &&
    req.headers == null &&
    req.body == null &&
    req.json == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.entries(fields).every(
      ([k, v]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[0],
    )
  )
}
const clean = (v) => v?.trim().replace(/\s+/g, ' ').toUpperCase() || ''
const placeholder =
  /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|TBD|NONE|NULL|UNAVAILABLE|BOX|VACANT|VARIOUS|MULTIPLE|NO ADDRESS|LOT|UNDEFINED|UNKN|ADDRESS|N A|NA)\b/
function writer(ctx, req, name) {
  const source = 'source_http_request_' + name
  let n = 0
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: 'rel_' + ++n })
  const trace = (k, entity, field) =>
    ctx.map(name, ['features', 0, 'attributes', k], { entity, field })
  async function put(type, value, key = type) {
    await ctx.writeJson(key, value)
    await link(type + '_has_source_http_request', key, source)
    return key
  }
  async function begin() {
    await ctx.writeJson(source, req)
    await link(
      'source_http_request_has_source_document',
      source,
      ctx.input.capture_documents[name],
    )
  }
  return { link, put, trace, begin }
}
function site(a) {
  const number = clean(a.loc_num),
    pre = clean(a.loc_ns),
    unit = clean(a.loc_apt)
  const line = clean(a.loc_alpha)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '.-]+$/.test(line) ||
    placeholder.test(line)
  )
    return null
  if (pre && !/^(N|NE|E|SE|S|SW|W|NW)$/.test(pre)) return null
  if (
    unit &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      placeholder.test(unit) ||
      /^0+$/.test(unit))
  )
    return null
  // loc_ns and loc_apt are separate. Do not discard secondary labels in loc_alpha.
  if (
    /\b(?:N|NE|E|SE|S|SW|W|NW|UNITS?|APT|STE|SUITE|BLDG|AND|HWY|HIGHWAY|ROUTE)\b/.test(
      line,
    )
  )
    return null
  const words = line.split(' ')
  let suffix = words.pop()
  const expanded = {
    DRIVE: 'DR',
    ROAD: 'RD',
    STREET: 'ST',
    AVENUE: 'AVE',
    COURT: 'CT',
    LANE: 'LN',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    CIRCLE: 'CIR',
    COVE: 'CV',
    TERRACE: 'TER',
    PARKWAY: 'PKWY',
    TRAIL: 'TRL',
  }
  suffix = expanded[suffix] || suffix
  if (
    !/^(DR|RD|ST|AVE|CT|LN|BLVD|PL|CIR|CV|TER|PKWY|TRL|WAY|PT|RUN|PLZ|WALK|SQ|TRCE|XING|LOOP|PASS|BND|PATH|HTS|ALY|RDG|HOLW|VW|EXT|GLN|BYP|PLN|EXPY|BCH|PARK|GRV|HLS|HL|CRK|BR|GDNS|GRN|ESTS|FLS|LK|PLNS|DRS)$/.test(
      suffix,
    ) ||
    !words.length ||
    !/[A-Z]/.test(words.join(' '))
  )
    return null
  return {
    country_code: 'US',
    state_code: 'MS',
    county_name: 'Hinds',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: words.join(' '),
    street_pre_directional_text: pre || null,
    street_post_directional_text: null,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit || null,
    route_number: null,
  }
}
export async function handler(ctx) {
  const archive = ctx.input?.captures,
    c = archive?.captures
  if (
    !Array.isArray(c) ||
    c.length !== 1 ||
    c[0]?.name !== 'parcel' ||
    !ctx.input.capture_documents?.parcel
  )
    return ctx.block('UNSUPPORTED_ARCHIVE')
  const req = c[0].request,
    id =
      archive.request_identifier ??
      /^PARCEL_F='([^']+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1]
  if (
    !pin(id) ||
    !matches(req, id) ||
    archive.sourceUrl !== href(req) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('PARCEL_REQUEST_MISMATCH')
  let d
  try {
    d = JSON.parse(await ctx.readCapture('parcel'))
  } catch {
    return ctx.reject('MALFORMED_CAPTURE')
  }
  if ([429, 502, 503, 504].includes(d?.error?.code))
    return ctx.retry('SERVICE_UNAVAILABLE')
  if (!exact(d, id)) return ctx.reject('INVALID_PARCEL')
  const { attributes: a, geometry, centroid } = d.features[0]
  if (
    fields.some(
      (k) =>
        a[k] != null &&
        (['sales_date', 'acres_gis'].includes(k)
          ? !Number.isFinite(a[k])
          : typeof a[k] !== 'string'),
    )
  )
    return ctx.reject('INVALID_FIELD_TYPE')
  if (!clean(a.loc_num) || /^0+$/.test(clean(a.loc_num)) || !clean(a.loc_alpha))
    return ctx.skip('NO_NUMBERED_SITE')
  const address = site(a)
  if (!address) return ctx.reject('INVALID_SITUS')
  const rings = geometry?.rings
  if (
    d.geometryType !== 'esriGeometryPolygon' ||
    d.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length ||
    rings.some(
      (r) =>
        !Array.isArray(r) ||
        r.length < 4 ||
        r.some(
          (p) =>
            !Array.isArray(p) ||
            p.length !== 2 ||
            !p.every(Number.isFinite) ||
            p[0] < -90.85 ||
            p[0] > -90.04 ||
            p[1] < 32 ||
            p[1] > 32.66,
        ) ||
        r[0].join() !== r.at(-1).join(),
    )
  )
    return ctx.reject('INVALID_BOUNDARY')
  // Use the service point for the parcel, never an inferred building position.
  if (
    !Number.isFinite(centroid?.x) ||
    !Number.isFinite(centroid?.y) ||
    centroid.x < -90.85 ||
    centroid.x > -90.04 ||
    centroid.y < 32 ||
    centroid.y > 32.66
  )
    return ctx.reject('INVALID_CENTROID')
  const location = {
    latitude: centroid.y,
    longitude: centroid.x,
    township: null,
    range: null,
    section: null,
    block: null,
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const year = clean(a.bm_year)
  if (year && !/^0+$/.test(year)) {
    if (
      !/^\d{4}$/.test(year) ||
      Number(year) < 1700 ||
      Number(year) > new Date().getUTCFullYear()
    )
      return ctx.reject('INVALID_BUILD_YEAR')
    property.property_structure_built_year = Number(year)
  }
  // True-value components and assessed components are separate. There is no roll year.
  const amounts = ['tv_land', 'tv_imp', 'ass_land', 'ass_imp'].map((k) =>
    clean(a[k]),
  )
  if (
    amounts.some(
      (v) => v && (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v))),
    )
  )
    return ctx.reject('INVALID_VALUATION')
  const [land, imp, assLand, assImp] = amounts.map((v) =>
    v ? Number(v) : null,
  )
  for (const [tv, ass] of [
    [land, assLand],
    [imp, assImp],
  ]) {
    if (tv != null && ass != null && ass > tv)
      return ctx.reject('CONFLICTING_VALUATION')
  }
  const tax = {
    tax_year: null,
    property_building_amount: imp,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  if (land != null) tax.property_land_amount = land
  if (assLand != null && assImp != null) {
    if (!Number.isSafeInteger(assLand + assImp))
      return ctx.reject('INVALID_VALUATION')
    tax.property_assessed_value_amount = assLand + assImp
  }
  const hasTax = Object.values(tax).some((v) => v > 0)
  // One YYYYMMDD value. Zero is missing and there is no parcel allocation evidence.
  let sale
  if (a.sales_date != null && a.sales_date !== 0) {
    const raw = String(a.sales_date)
    const date = raw.slice(0, 4) + '-' + raw.slice(4, 6) + '-' + raw.slice(6)
    const when = Date.parse(date + 'T00:00:00Z')
    if (
      !/^\d{8}$/.test(raw) ||
      !Number.isFinite(when) ||
      when < Date.UTC(1700, 0, 1) ||
      when > Date.now() ||
      new Date(when).toISOString().slice(0, 10) !== date
    )
      return ctx.reject('INVALID_SALE_DATE')
    sale = { ownership_transfer_date: date }
  }
  // The polygon schema has no interior ring semantics. Never fill a hole.
  for (const ring of rings) {
    let area = 0
    for (let i = 1; i < ring.length; i++) {
      const [x, y] = ring[i - 1],
        [u, v] = ring[i]
      area +=
        (x - ring[0][0]) * (v - ring[0][1]) -
        (u - ring[0][0]) * (y - ring[0][1])
    }
    if (!area) return ctx.reject('INVALID_BOUNDARY')
    if (area > 0) return ctx.block('UNSUPPORTED_INTERIOR_RING')
  }
  if (a.acres_gis < 0) return ctx.reject('INVALID_AREA')
  const { begin, link, put, trace } = writer(ctx, req, 'parcel')
  await begin()
  trace('PARCEL_F', 'property', 'parcel_identifier')
  if (property.property_structure_built_year)
    trace('bm_year', 'property', 'property_structure_built_year')
  await put('property', property)
  for (const [field, key] of Object.entries({
    street_number: 'loc_num',
    street_pre_directional_text: 'loc_ns',
    street_name: 'loc_alpha',
    street_suffix_type: 'loc_alpha',
    unit_identifier: 'loc_apt',
  }))
    if (address[field]) trace(key, 'normalized_address', field)
  await link(
    'property_has_address',
    'property',
    await put('normalized_address', address),
  )
  await link(
    'property_has_file',
    'property',
    await put('file', {
      name: 'Hinds County GIS parcel ' + id + '.json',
      original_url: href(req),
    }),
  )

  for (const [key, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcel', ['features', 0, 'centroid', key], {
      entity: 'location',
      field,
    })
  await link(
    'property_has_location',
    'property',
    await put('location', location),
  )
  if (hasTax) {
    if (land != null) trace('tv_land', 'tax', 'property_land_amount')
    if (imp != null) trace('tv_imp', 'tax', 'property_building_amount')
    if (tax.property_assessed_value_amount != null) {
      trace('ass_land', 'tax', 'property_assessed_value_amount')
      trace('ass_imp', 'tax', 'property_assessed_value_amount')
    }
    await link('property_has_tax', 'property', await put('tax', tax))
  }
  if (sale) {
    trace('sales_date', 'sales_history', 'ownership_transfer_date')
    await link(
      'property_has_sales_history',
      'property',
      await put('sales_history', sale),
    )
  }
  trace('PARCEL_F', 'parcel', 'parcel_identifier')
  await link(
    'property_has_parcel',
    'property',
    await put('parcel', { parcel_identifier: id }),
  )
  for (const [i, ring] of rings.entries()) {
    const name = 'geometry_' + i
    const polygon = ring.map(([longitude, latitude]) => ({
      longitude,
      latitude,
    }))
    ctx.map('parcel', ['features', 0, 'geometry', 'rings', i], {
      entity: name,
      field: 'polygon',
    })
    await link(
      'parcel_has_geometry',
      'parcel',
      await put('geometry', { polygon }, name),
    )
  }
  if (a.acres_gis > 0) {
    const lot = {
      lot_size_acre: a.acres_gis,
      lot_area_sqft: null,
      lot_type:
        a.acres_gis > 0.25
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
    }
    for (const field of ['lot_size_acre', 'lot_type'])
      trace('acres_gis', 'lot', field)
    await link('property_has_lot', 'property', await put('lot', lot))
  }
}
