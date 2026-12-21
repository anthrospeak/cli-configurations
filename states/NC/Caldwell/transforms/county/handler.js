const pin = (id) => typeof id === 'string' && /^(?!0{10})\d{10}$/.test(id)
// The county already joins these address points to parcel assessments.
// Require one site and agreement between the two NCPIN columns.
const fields =
  'NCPIN,NCPIN_1,PID,Address,House_No,House_Sub,Apt,Street_Nam,Street_Ext,Dir,AddrCity,AddrZip,FullPropAddress,LegalDesc,ZoningInfo,TotalCalcAcres,LandValue,BuildingValue,ObxfValue,AssessedValue,MarketValue'.split(
    ',',
  )
function request(id) {
  return {
    url: 'https://gis.caldwellcountync.org/arcgis/rest/services/OpenGov/OpenGov/MapServer/0/query',
    method: 'GET',
    multiValueQueryString: {
      where: ["NCPIN_1='" + id + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['true'],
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
    a?.NCPIN === id &&
    a.NCPIN_1 === id &&
    typeof a.PID === 'string' &&
    /^[A-Z0-9][A-Z0-9 -]*$/.test(a.PID) &&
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
function matches(req, ...args) {
  const expected = request(...args),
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
const suffixes = {
  ROAD: 'Rd',
  DRIVE: 'Dr',
  LANE: 'Ln',
  STREET: 'St',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  WAY: 'Way',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  AVENUE: 'Ave',
  PARKWAY: 'Pkwy',
  TERRACE: 'Ter',
  COVE: 'Cv',
  RIDGE: 'Rdg',
  POINT: 'Pt',
  LOOP: 'Loop',
  TRACE: 'Trce',
  CROSSING: 'Xing',
  RUN: 'Run',
  PATH: 'Path',
  WALK: 'Walk',
  SQUARE: 'Sq',
  HEIGHTS: 'Hts',
  VIEW: 'Vw',
  HILL: 'Hl',
  HILLS: 'Hls',
  BEND: 'Bnd',
  LANDING: 'Lndg',
  EXTENSION: 'Ext',
  PASS: 'Pass',
  GLEN: 'Gln',
  HOLLOW: 'Holw',
  CREEK: 'Crk',
}
const suffix = (s) =>
  suffixes[s] || Object.values(suffixes).find((x) => x.toUpperCase() === s)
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
const direction = (s) =>
  directions[s] || (/^(N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
function site(line, city, zip, apt) {
  if ([line, city, zip, apt].some((x) => x != null && typeof x !== 'string'))
    return null
  city = clean(city)
  zip = clean(zip)
  if (city && (!/^[A-Z][A-Z '-]*$/.test(city) || placeholder.test(city)))
    return null
  if (zip && !/^28\d{3}$/.test(zip)) return null
  const words = clean(line).split(' ')
  const number = words.shift()
  let unit = clean(apt).replace(/^(?:APT |UNIT |STE |SUITE |#)\s*/, '')
  if (
    /^(APT|UNIT|STE|SUITE|#)$/.test(words.at(-2)) ||
    /^#/.test(words.at(-1))
  ) {
    const inline = words.pop().replace(/^#/, '')
    if (/^(APT|UNIT|STE|SUITE|#)$/.test(words.at(-1))) words.pop()
    if (!inline || (unit && unit !== inline)) return null
    unit = inline
  }
  if (
    unit &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      placeholder.test(unit) ||
      /^0+$/.test(unit))
  )
    return null
  const post = direction(words.at(-1))
  if (post) words.pop()
  const type = suffix(words.pop())
  const pre = words.length > 1 ? direction(words[0]) : null
  if (pre) words.shift()
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !type ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    placeholder.test(name) ||
    /\b(AND|OR|PO BOX|APT|UNIT|STE|SUITE|BLDG|HWY|HIGHWAY|ROUTE)\b/.test(name)
  )
    return null
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Caldwell',
    city_name: city || null,
    postal_code: zip || null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: type,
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
      /^NCPIN_1='(\d{10})'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1]
  if (
    !pin(id) ||
    !matches(req, id) ||
    archive.sourceUrl !== href(req) ||
    (ctx.input.parcel != null && ctx.input.parcel.parcel_identifier !== id)
  )
    return ctx.reject('PARCEL_REQUEST_MISMATCH')
  const raw = await ctx.readCapture('parcel')
  let d
  try {
    d = JSON.parse(raw)
  } catch {
    return ctx.reject('MALFORMED_CAPTURE')
  }
  if ([429, 502, 503, 504].includes(d?.error?.code))
    return ctx.retry('SERVICE_UNAVAILABLE')
  if (!exact(d, id)) return ctx.reject('INVALID_PARCEL')
  const { attributes: a, geometry: g } = d.features[0]
  const amounts = {
    LandValue: 'property_land_amount',
    BuildingValue: 'property_building_amount',
    AssessedValue: 'property_assessed_value_amount',
    MarketValue: 'property_market_value_amount',
  }
  if (
    fields.some(
      (k) =>
        a[k] != null &&
        typeof a[k] !==
          (Object.hasOwn(amounts, k) ||
          ['ObxfValue', 'House_No', 'TotalCalcAcres'].includes(k)
            ? 'number'
            : 'string'),
    )
  )
    return ctx.reject('INVALID_FIELD_TYPE')
  if (!clean(a.Address)) return ctx.skip('NO_NUMBERED_SITE')
  const address = site(a.Address, a.AddrCity, a.AddrZip, a.Apt)
  if (
    !address ||
    !Number.isSafeInteger(a.House_No) ||
    address.street_number !== String(a.House_No) + clean(a.House_Sub) ||
    clean(a.Street_Nam) !== address.street_name ||
    suffix(clean(a.Street_Ext)) !== address.street_suffix_type ||
    (clean(a.Dir) &&
      (!direction(clean(a.Dir)) ||
        ![
          address.street_pre_directional_text,
          address.street_post_directional_text,
        ].includes(direction(clean(a.Dir)))))
  )
    return ctx.reject('INVALID_SITUS')
  if (clean(a.FullPropAddress) && clean(a.FullPropAddress) !== '0') {
    const other = site(a.FullPropAddress, a.AddrCity, a.AddrZip, a.Apt)
    if (
      !other ||
      Object.keys(address).some(
        (k) =>
          other[k] !== address[k] &&
          !(
            k === 'street_post_directional_text' &&
            !other[k] &&
            direction(clean(a.Dir)) === address[k]
          ),
      )
    )
      return ctx.reject('CONFLICTING_SITUS')
  }
  if (
    d.geometryType !== 'esriGeometryPoint' ||
    d.spatialReference?.wkid !== 4326 ||
    !Number.isFinite(g?.x) ||
    !Number.isFinite(g?.y) ||
    g.x < -82 ||
    g.x > -81 ||
    g.y < 35.6 ||
    g.y > 36.3
  )
    return ctx.reject('INVALID_SITE_POINT')
  const location = {
    latitude: g.y,
    longitude: g.x,
    township: null,
    range: null,
    section: null,
    block: null,
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: a.LegalDesc?.trim() || null,
  }
  if (a.ZoningInfo?.trim()) property.zoning = a.ZoningInfo.trim()
  const tax = {
    tax_year: null,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  for (const k of [...Object.keys(amounts), 'ObxfValue']) {
    if (a[k] == null) continue
    if (!Number.isSafeInteger(a[k]) || a[k] < 0)
      return ctx.reject('INVALID_VALUATION')
    if (k !== 'ObxfValue') tax[amounts[k]] = a[k]
  }
  // Other buildings and extra features contribute to market value but have no separate tax field.
  if (
    ['MarketValue', 'LandValue', 'BuildingValue', 'ObxfValue'].every(
      (k) => a[k] != null,
    ) &&
    a.MarketValue !== a.LandValue + a.BuildingValue + a.ObxfValue
  )
    return ctx.reject('CONFLICTING_VALUATION')
  const hasTax = Object.values(tax).some((v) => v > 0)
  if (
    a.TotalCalcAcres != null &&
    (!Number.isFinite(a.TotalCalcAcres) || a.TotalCalcAcres < 0)
  )
    return ctx.reject('INVALID_AREA')
  const { begin, link, put, trace } = writer(ctx, req, 'parcel')
  await begin()
  for (const key of ['NCPIN', 'NCPIN_1'])
    trace(key, 'property', 'parcel_identifier')
  if (property.property_legal_description_text)
    trace('LegalDesc', 'property', 'property_legal_description_text')
  if (property.zoning) trace('ZoningInfo', 'property', 'zoning')
  await put('property', property)
  for (const [field, value] of Object.entries(address))
    if (value && !['country_code', 'state_code', 'county_name'].includes(field))
      trace(
        {
          city_name: 'AddrCity',
          postal_code: 'AddrZip',
          unit_identifier: a.Apt ? 'Apt' : 'Address',
        }[field] || 'Address',
        'normalized_address',
        field,
      )
  await link(
    'property_has_address',
    'property',
    await put('normalized_address', address),
  )
  await link(
    'property_has_file',
    'property',
    await put('file', {
      name: 'Caldwell County GIS site ' + id + '.json',
      original_url: href(req),
    }),
  )
  for (const [key, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('parcel', ['features', 0, 'geometry', key], {
      entity: 'location',
      field,
    })
  await link(
    'property_has_location',
    'property',
    await put('location', location),
  )
  if (hasTax) {
    for (const [key, field] of Object.entries(amounts))
      if (tax[field] != null) trace(key, 'tax', field)
    await link('property_has_tax', 'property', await put('tax', tax))
  }
  trace('NCPIN_1', 'parcel', 'parcel_identifier')
  await link(
    'property_has_parcel',
    'property',
    await put('parcel', { parcel_identifier: id }),
  )
  if (a.TotalCalcAcres > 0) {
    const lot = {
      lot_size_acre: a.TotalCalcAcres,
      lot_area_sqft: null,
      lot_type:
        a.TotalCalcAcres > 0.25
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
      trace('TotalCalcAcres', 'lot', field)
    await link('property_has_lot', 'property', await put('lot', lot))
  }
}
