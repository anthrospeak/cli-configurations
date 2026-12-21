// City of Virginia Beach. Project only situs, property, valuation or deed evidence.
// The city requires a disclaimer on applications displaying modified Property Sales
// data. See https://www.arcgis.com/home/item.html?id=948bc15e637c4bd6a65fb94ae633e052
const layers = {
  sites: [
    'Residential_Address_Points_w_Housing_Structure',
    'GPIN,STR_NUM,STR_NAME,STR_TYPE,STR_DIR,STR_UNIT,ZIP_CODE,ZIP_EXT,PROP_ADDRESS,IS_PRIMARY,LAND_USE,ZONING,YEAR_BUILT,LEGAL_DESCR,LOT_NUMBER,LATITUDE,LONGITUDE,LAND_VALUE,IMPROVEMENT_VALUE,TOTAL_VALUE',
    2,
  ],
  transfers: [
    'Property_Sales_',
    'GPIN,Street_Address,City,State,Zip_Code,Sales_Date,Document_Number,Deed_Book,Deed_Page',
    500,
  ],
}
const valid = (id) => typeof id === 'string' && /^\d{14}$/.test(id) && !/^0+$/.test(id)
function request(name, id) {
  const [service, fields, limit] = layers[name]
  return {
    method: 'GET',
    url:
      'https://services2.arcgis.com/CyVvlIiUfRBmMQuu/arcgis/rest/services/' +
      service +
      '/FeatureServer/0/query',
    multiValueQueryString: {
      where: ["GPIN='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: [String(limit)],
      f: ['json'],
    },
  }
}
function validRows(name, id, d) {
  const fields = layers[name][1].split(',')
  return (
    valid(id) &&
    !d?.error &&
    !d?.exceededTransferLimit &&
    Array.isArray(d?.features) &&
    d.features.length < layers[name][2] &&
    (name !== 'sites' || d.features.length === 1) &&
    d.features.every(
      (f) =>
        f?.attributes?.GPIN === id &&
        Object.keys(f.attributes).length === fields.length &&
        fields.every((k) => Object.hasOwn(f.attributes, k)),
    )
  )
}
function matches(actual, name, id) {
  const expected = request(name, id)
  const q = actual?.multiValueQueryString
  return (
    actual?.url === expected.url &&
    actual.method === 'GET' &&
    Object.keys(actual).sort().join() === 'method,multiValueQueryString,url' &&
    q &&
    Object.keys(q).length === Object.keys(expected.multiValueQueryString).length &&
    Object.entries(expected.multiValueQueryString).every(
      ([k, [v]]) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v,
    )
  )
}
const names = Object.keys(layers)
class Invalid extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
function requireFact(ok, code) {
  if (!ok) throw new Invalid(code)
}
const temporary = {}
function clean(v) {
  requireFact(v == null || typeof v === 'string', 'INVALID_FIELD')
  return (v ?? '').trim().replace(/\s+/g, ' ')
}
const upper = (v) => clean(v).toUpperCase()
function read(ctx, archive) {
  const id = ctx.input.parcel?.parcel_identifier,
    key = archive.request_identifier,
    a = archive.assembly
  requireFact(
    valid(id) &&
      typeof key === 'string' &&
      a?.record_key === key &&
      a.dataset === 'events' &&
      a.assembler === 'by_gpin' &&
      Array.isArray(a.sources) &&
      a.sources.length === names.length,
    'INVALID_ASSEMBLY',
  )
  const result = { id, key }
  for (const c of archive.captures) {
    const n = c.name,
      src = a.sources.find((s) => s?.source_id === n),
      p = c.provenance
    requireFact(
      src &&
        p?.source_id === n &&
        c.type === 'json' &&
        p.original_name === n &&
        p.input_key === src.key &&
        /^[a-f0-9]{64}$/.test(src.sha256) &&
        p.input_sha256 === src.sha256 &&
        matches(p.original_request, n, id) &&
        matches(c.request, n, id) &&
        c.path === 'captures/' + n + '.json',
      'INVALID_PROVENANCE',
    )
    const raw = ctx.readCaptureBytes(n).toString()
    let d
    try {
      d = JSON.parse(raw)
    } catch {
      throw new Invalid('INVALID_JSON')
    }
    if ([429, 502, 503, 504].includes(d?.error?.code)) throw temporary
    requireFact(validRows(n, id, d), 'INVALID_LAYER_ROWS')
    result[n] = d.features
  }
  return result
}
const direction = /^(?:[NS][EW]?|[EW])$/
function address(number, pre, street, type, post, unit, city, zip, plus) {
  const long = {
    AV: 'Ave',
    AVENUE: 'Ave',
    STREET: 'St',
    ROAD: 'Rd',
    COURT: 'Ct',
    BOULEVARD: 'Blvd',
    LANE: 'Ln',
    DRIVE: 'Dr',
    PLACE: 'Pl',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    TERRACE: 'Ter',
    SQUARE: 'Sq',
    HIGHWAY: 'Hwy',
    CRESCENT: 'Cres',
    TRAIL: 'Trl',
    POINT: 'Pt',
    COVE: 'Cv',
    CROSSING: 'Xing',
    WALK: 'Walk',
    EXTENSION: 'Ext',
  }
  const suffix = Object.hasOwn(long, type)
    ? long[type]
    : type.slice(0, 1) + type.slice(1).toLowerCase()
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^99999/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(N|S|W|E|NW|NE|SW|SE|UNADDRESSED|UNKNOWN|UNASSIGNED|UNNAMED|NOT ASSIGNED|TBD|NONE|NULL|NO NAME|TEMPORARY|PENDING|UNAVAILABLE|PO BOX|P O BOX|APT|UNIT|LOT|STE|SUITE|BLDG|BLOCK|AND)\b/.test(
      street,
    ) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    !/^(Ave|St|Rd|Ct|Blvd|Ln|Dr|Pl|Cir|Pkwy|Ter|Sq|Hwy|Cres|Trl|Pt|Cv|Xing|Walk|Way|Loop|Run|Park|Mews|Row|Plz|Path|Cmn|Trce|Rdg|Vw|Hts|Lndg|Ext)$/.test(
      suffix,
    ) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(NONE|NULL|UNKNOWN|TBD|0+)$/.test(unit)))
  )
    return null
  return {
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: street,
    street_suffix_type: suffix,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus || null,
    state_code: 'VA',
    country_code: 'US',
    county_name: 'Virginia Beach city',
  }
}
// The cadastral point layer has no situs city. A GPIN with multiple points
// is ambiguous, even if one of those points is marked primary.
function facts({ id, sites }) {
  const s = sites[0].attributes
  const [num, pre, street, type, unit, zip, ext] = [
    s.STR_NUM,
    s.STR_DIR,
    s.STR_NAME,
    s.STR_TYPE,
    s.STR_UNIT,
    s.ZIP_CODE,
    s.ZIP_EXT,
  ].map(upper)
  const line = [num, pre, street, type].filter(Boolean).join(' ')
  const full = upper(s.PROP_ADDRESS)
  requireFact(
    s.IS_PRIMARY === '-1' &&
      (unit
        ? [' STE ', ' UNIT ', ' APT ', ' #'].some((sep) => full === line + sep + unit)
        : full === line),
    'SITE_CONFLICT',
  )
  const site = address(num, pre, street, type, '', unit, null, zip, ext)
  requireFact(
    site && /^234\d\d$/.test(zip) && (!ext || (/^\d{4}$/.test(ext) && ext !== '0000')),
    'INVALID_SITUS',
  )
  const { LATITUDE: latitude, LONGITUDE: longitude } = s
  requireFact(
    Number.isFinite(latitude) &&
      latitude > 36.5 &&
      latitude < 37 &&
      Number.isFinite(longitude) &&
      longitude > -76.3 &&
      longitude < -75.8,
    'INVALID_POINT',
  )
  const lot = clean(s.LOT_NUMBER)
  const location = {
    latitude,
    longitude,
    lot: lot && !/^0+$/.test(lot) ? lot : null,
    block: null,
    section: null,
    range: null,
    township: null,
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: clean(s.LEGAL_DESCR) || null,
  }
  if (clean(s.ZONING)) property.zoning = clean(s.ZONING)
  if (['SINGLE FAMILY OR DUPLEX', 'TOWN HOUSE'].includes(upper(s.LAND_USE)))
    property.property_usage_type = 'Residential'
  if (s.YEAR_BUILT != null && s.YEAR_BUILT !== 0) {
    requireFact(
      Number.isInteger(s.YEAR_BUILT) &&
        s.YEAR_BUILT >= 1600 &&
        s.YEAR_BUILT <= new Date().getUTCFullYear() + 1,
      'INVALID_YEAR_BUILT',
    )
    property.property_structure_built_year = s.YEAR_BUILT
  }
  return { property, site, location, full }
}
// The assessor describes sales and transfers. No parcel allocation is proven.
// Retain the full capture in each single-event group.
function records(f, data, ctx) {
  const days = new Set()
  const items = data.transfers.map(({ attributes: a }, i) => {
    requireFact(
      Number.isSafeInteger(a.Sales_Date) &&
        a.Sales_Date % 86400000 === 0 &&
        a.Sales_Date <= Date.now() &&
        a.Sales_Date > Date.UTC(1800, 0, 1),
      'INVALID_TRANSFER_DATE',
    )
    const day = new Date(a.Sales_Date).toISOString().slice(0, 10)
    requireFact(
      !['1900-01-01', '1970-01-01', '1899-12-30'].includes(day) && !days.has(day),
      'AMBIGUOUS_TRANSFER',
    )
    days.add(day)
    return { i, day, key: data.id + '_' + a.Sales_Date }
  })
  if (!items.length && data.id === data.key) return { outcome: ctx.skip('NO_TRANSFERS') }
  const item = items.find((x) => x.key === data.key)
  requireFact(item, 'INVALID_EVENT_KEY')
  const a = data.transfers[item.i].attributes
  const city = upper(a.City),
    zip = /^(234[0-9]{2})(?:-([0-9]{4}))?$/.exec(clean(a.Zip_Code))
  requireFact(
    upper(a.Street_Address) === f.full &&
      city === 'VIRGINIA BEACH' &&
      upper(a.State) === 'VA' &&
      zip &&
      zip[1] === f.site.postal_code &&
      (!zip[2] || !f.site.plus_four_postal_code || zip[2] === f.site.plus_four_postal_code),
    'TRANSFER_SITE_CONFLICT',
  )
  return { ...f, item, site: { ...f.site, city_name: city, plus_four_postal_code: zip[2] || null } }
}
async function publish({ emit, link, trace }, r) {
  const { i, day } = r.item
  for (const [k, field] of [
    ['Street_Address', 'street_name'],
    ['City', 'city_name'],
    ['State', 'state_code'],
    ['Zip_Code', 'postal_code'],
    ['Zip_Code', 'plus_four_postal_code'],
  ])
    if (r.site[field]) trace('transfers', i, k, 'normalized_address', field)
  await link(
    'normalized_address_has_source_http_request',
    'normalized_address',
    'source_http_request_transfers',
  )
  const name = 'sales_history'
  trace('transfers', i, 'Sales_Date', name, 'ownership_transfer_date')
  await emit('sales_history', { ownership_transfer_date: day }, 'transfers', name)
  await link('property_has_sales_history', 'property', name)
  await link('sales_history_has_file', name, 'file_transfers')
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replaceAll("'", '%27'))
      .join('&')
  )
}
export async function handler(ctx) {
  const archive = ctx.input.captures
  if (
    !Array.isArray(archive?.captures) ||
    archive.captures.length !== names.length ||
    !names.every((n) => archive.captures.some((c) => c?.name === n))
  )
    return ctx.reject('INVALID_CAPTURE_SET')
  if (names.some((n) => !ctx.input.capture_documents?.[n]))
    return ctx.block('EMBED_CAPTURES_REQUIRED')
  let r, data
  try {
    data = read(ctx, archive)
    r = records(facts(data), data, ctx)
  } catch (e) {
    if (e === temporary) return ctx.retry('GIS_UNAVAILABLE')
    if (e instanceof Invalid) return ctx.reject(e.code)
    throw e
  }
  if ('outcome' in r) return r.outcome
  const trace = (n, i, k, entity, field) =>
    ctx.map(n, ['features', i, 'attributes', k], { entity, field })
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  const req = (n) => 'source_http_request_' + n
  async function emit(type, value, n, key = type) {
    await ctx.writeJson(key, value)
    await link(type + '_has_source_http_request', key, req(n))
  }
  for (const [entity, value, fields] of [
    [
      'property',
      r.property,
      {
        GPIN: 'parcel_identifier',
        LEGAL_DESCR: 'property_legal_description_text',
        ZONING: 'zoning',
        YEAR_BUILT: 'property_structure_built_year',
        LAND_USE: 'property_usage_type',
      },
    ],
    [
      'normalized_address',
      r.site,
      {
        STR_NUM: 'street_number',
        STR_NAME: 'street_name',
        STR_TYPE: 'street_suffix_type',
        STR_DIR: 'street_pre_directional_text',
        STR_UNIT: 'unit_identifier',
        ZIP_CODE: 'postal_code',
        ZIP_EXT: 'plus_four_postal_code',
      },
    ],
    ['location', r.location, { LATITUDE: 'latitude', LONGITUDE: 'longitude', LOT_NUMBER: 'lot' }],
  ])
    for (const [k, field] of Object.entries(fields))
      if (value[field] != null && data.sites[0].attributes[k] != null)
        trace('sites', 0, k, entity, field)
  for (const c of archive.captures) {
    const n = c.name
    await ctx.writeJson(req(n), c.request)
    await link('source_http_request_has_source_document', req(n), ctx.input.capture_documents[n])
  }
  await emit('property', r.property, 'sites')
  await emit('normalized_address', r.site, 'sites')
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', r.location, 'sites')
  await link('property_has_location', 'property', 'location')
  for (const n of names) {
    await emit(
      'file',
      {
        name:
          n === 'sites'
            ? 'Virginia Beach residential address points'
            : 'Virginia Beach assessor property sales',
        original_url: href(request(n, data.id)),
        file_format: null,
      },
      n,
      'file_' + n,
    )
    await link('property_has_file', 'property', 'file_' + n)
  }
  await publish({ emit, link, trace }, r)
}
