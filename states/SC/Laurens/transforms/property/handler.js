const validId = (id) =>
  typeof id === 'string' && /^(?!000-)\d{3}-[A-Z0-9]{2}-[A-Z0-9]{2}-\d{3}(?:\.\d{3})?$/.test(id)
const url =
  'https://www.laurenscountygis.org/arcgis/rest/services/Pebble/TaxParcel/MapServer/5/query'
const fields = ['TMS', 'Property_Address', 'Acres', 'Sale_Date', 'Deed_Book', 'Deed_Page']
const query = (id) => ({
  where: ["TMS='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['false'],
  f: ['json'],
})
function parcel(data, id) {
  const a = data?.features?.[0]?.attributes
  if (
    !Array.isArray(data?.features) ||
    data.features.length !== 1 ||
    data.error ||
    data.exceededTransferLimit ||
    a?.TMS !== id ||
    Object.keys(a).length !== fields.length ||
    !fields.every((k) => a[k] === null || typeof a[k] === 'string')
  )
    return null
  return a
}
// Both offices print a street line without a situs city or ZIP.
function siteAddress(raw) {
  const line = raw
    ?.trim()
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/[ \t]+/g, ' ')
  if (
    !line ||
    /[\r\n]|\b(?:UNKNOWN|VACANT|NONE|PENDING|UNAVAILABLE|UNDESIGNATED|UNDEFINED|UNDEVELOPED|UNDETERMINED|NOT AVAILABLE|TEST|INVALID|NOT SET|UNASSIGNED|UNNAMED|NOT ASSIGNED|NO NAME|TBD|UNK|NULL|NA|N A|ADDRESS|AND|OR|VARIOUS|MULTIPLE|BOX|PO|P O|TRACT)\b/.test(
      line,
    )
  )
    return null
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/.exec(line)
  if (unit && /^(?:0+|NONE|NA|N-A|UNKNOWN)$/.test(unit[1])) return null
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = words.shift()
  if (!/^[1-9]\d{0,6}[A-Z]?$/.test(street_number)) return null
  const dir = (w) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[w] ||
    (/^(N|S|E|W|NE|SE|NW|SW)$/.test(w) ? w : null)
  const post = dir(words.at(-1))
  if (post) words.pop()
  const pre = words.length > 2 ? dir(words[0]) : null
  if (pre) words.shift()
  const route = /^(?:HIGHWAY|HWY) ([1-9]\d{0,3}[A-Z]?)$/.exec(words.join(' '))
  const suffix = {
    STREET: 'St',
    ST: 'St',
    DRIVE: 'Dr',
    DR: 'Dr',
    ROAD: 'Rd',
    RD: 'Rd',
    LANE: 'Ln',
    LN: 'Ln',
    COURT: 'Ct',
    CT: 'Ct',
    CIRCLE: 'Cir',
    CIR: 'Cir',
    AVENUE: 'Ave',
    AVE: 'Ave',
    BOULEVARD: 'Blvd',
    BLVD: 'Blvd',
    WAY: 'Way',
    PARKWAY: 'Pkwy',
    PKWY: 'Pkwy',
    PLACE: 'Pl',
    PL: 'Pl',
    TRAIL: 'Trl',
    TRL: 'Trl',
    TERRACE: 'Ter',
    TER: 'Ter',
    RUN: 'Run',
    LOOP: 'Loop',
    EXT: 'Ext',
    HIGHWAY: 'Hwy',
    HWY: 'Hwy',
  }
  const type = route ? null : suffix[words.pop()]
  const street_name = route ? 'HIGHWAY ' + route[1] : words.join(' ')
  if (
    !route &&
    (!type ||
      !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
      !/[A-Z]/.test(street_name) ||
      /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG|E|N|NE|NW|S|SE|SW|W)\b/.test(street_name) ||
      words.some((w, i) => suffix[w] && /^\d/.test(words[i + 1])))
  )
    return null
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Laurens',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: route?.[1] || null,
    unit_identifier: unit?.[1] || null,
  }
}

function writer(ctx) {
  let n = 0
  const link = (type, from, to) => ctx.writeRelationship({ type, from, to, name: 'rel_' + ++n })
  async function emit(type, value, source, key = type) {
    await ctx.writeJson(key, value)
    await link(type + '_has_source_http_request', key, source)
    return key
  }
  async function base(id, address, source) {
    await emit(
      'property',
      { parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null },
      source,
    )
    await link(
      'property_has_address',
      'property',
      await emit('normalized_address', address, source),
    )
    await link(
      'property_has_location',
      'property',
      await emit(
        'location',
        {
          latitude: null,
          longitude: null,
          block: null,
          lot: null,
          range: null,
          township: null,
          section: null,
        },
        source,
      ),
    )
  }
  return { link, emit, base }
}
function verifiedRequest(r, url, query) {
  const q = r?.multiValueQueryString
  return (
    r?.method === 'GET' &&
    r.url === url &&
    Object.keys(r).length === 3 &&
    q &&
    Object.keys(q).length === Object.keys(query).length &&
    Object.keys(query).every(
      (k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === query[k][0],
    )
  )
}
export async function handler(ctx) {
  const { captures, capture_documents: docs, parcel: seed } = ctx.input
  const c = captures?.captures?.[0]
  if (captures?.captures?.length !== 1 || c?.name !== 'parcel')
    return ctx.reject('EXPECTED_ONE_PARCEL')
  if (!docs?.parcel) return ctx.block('EMBED_CAPTURES_REQUIRED')
  const id = captures.request_identifier ?? seed?.parcel_identifier
  if (
    !validId(id) ||
    (seed && seed.parcel_identifier !== id) ||
    !verifiedRequest(c.request, url, query(id))
  )
    return ctx.reject('INVALID_PARCEL_REQUEST')
  let data
  try {
    data = JSON.parse(ctx.readCaptureBytes('parcel').toString())
  } catch (e) {
    if (e instanceof SyntaxError) return ctx.reject('INVALID_PARCEL_JSON')
    throw e
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return ctx.retry('GIS_UNAVAILABLE')
  if ([401, 403, 498, 499].includes(data?.error?.code)) return ctx.block('GIS_ACCESS_REQUIRED')
  const a = parcel(data, id)
  if (!a) return ctx.reject('PARCEL_MISMATCH')
  const address = siteAddress(a.Property_Address)
  if (!address) return ctx.reject('INVALID_SITUS')
  const raw = a.Sale_Date?.trim()
  let sale
  if (raw) {
    if (!/^\d{8}$/.test(raw)) return ctx.reject('INVALID_SALE_DATE')
    sale = raw.slice(0, 4) + '-' + raw.slice(4, 6) + '-' + raw.slice(6)
    const d = Date.parse(sale)
    if (
      !Number.isFinite(d) ||
      sale < '1800-01-01' ||
      ['1899-12-30', '1900-01-01'].includes(sale) ||
      d > Date.now() ||
      new Date(d).toISOString().slice(0, 10) !== sale
    )
      return ctx.reject('INVALID_SALE_DATE')
  }
  const size = a.Acres?.trim()
  if (size && !/^(?:\d+|\d*\.\d{1,6})$/.test(size)) return ctx.reject('INVALID_ACREAGE')
  const acres = size ? Number(size) : null
  if (acres && (acres * 43560 < 0.5 || !Number.isSafeInteger(Math.round(acres * 43560))))
    return ctx.reject('INVALID_ACREAGE')
  const book = a.Deed_Book?.trim(),
    page = a.Deed_Page?.trim()
  const reference = (x) => /^[A-Z0-9-]*[1-9][A-Z0-9-]*$/i.test(x || '')

  const trace = (key, entity, field) =>
    ctx.map('parcel', ['features', 0, 'attributes', key], { entity, field })
  trace('TMS', 'property', 'parcel_identifier')
  for (const [k, v] of Object.entries(address))
    if (v && !['country_code', 'state_code', 'county_name'].includes(k))
      trace('Property_Address', 'normalized_address', k)
  const { base, link, emit } = writer(ctx)
  const source = 'source_http_request'
  await ctx.writeJson(source, c.request)
  await link('source_http_request_has_source_document', source, docs.parcel)
  await base(id, address, source)
  const original_url =
    url +
    '?' +
    Object.entries(query(id))
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&')
  await link(
    'property_has_file',
    'property',
    await emit('file', { name: 'Laurens County GIS parcel', original_url }, source),
  )
  // The single sale field gives no parcel-level price allocation.
  if (sale) {
    trace('Sale_Date', 'sales_history', 'ownership_transfer_date')
    await link(
      'property_has_sales_history',
      'property',
      await emit('sales_history', { ownership_transfer_date: sale }, source),
    )
    if (reference(book) && reference(page)) {
      trace('Deed_Book', 'deed', 'book')
      trace('Deed_Page', 'deed', 'page')
      await link(
        'sales_history_has_deed',
        'sales_history',
        await emit('deed', { book, page }, source),
      )
      await link('deed_has_file', 'deed', 'file')
    }
  }
  trace('TMS', 'parcel', 'parcel_identifier')
  await link(
    'property_has_parcel',
    'property',
    await emit('parcel', { parcel_identifier: id }, source),
  )
  if (acres > 0) {
    for (const k of ['lot_type', 'lot_size_acre', 'lot_area_sqft']) trace('Acres', 'lot', k)
    const lot = {
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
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
    await link('property_has_lot', 'property', await emit('lot', lot, source))
  }
}
