// Hanover County public CivQuest. Informational use only. No resale.
// Request only parcel facts, never party names, mailing fields or consideration.
const layers = {
  master: [
    0,
    'GPIN,GPIN_1,PARCELID,PARCELSTATUS,PROPERTYADDRESS,HOUSENUMBER,STREET,STREETSUFFIX,CITY,ZIP,LEGALAREAACRES,ACRES_NUM,LEGALDESC,ZONING,SubdivisionDesc,Lot,Block,YEARBUILT,LIVINGAREA',
  ],

  valuations: [
    32,
    'GPIN,PARCELID,SAVEDATE,FISCALYEARLABEL,FISCALYEAR,FINALSAVENUMBER,LANDVALUE,IMPROVEMENTVALUE,TOTALVALUE',
  ],
}
const valid = (id) =>
  typeof id === 'string' && /^\d{4}-\d{2}-\d{4}$/.test(id) && id !== '0000-00-0000'
function request(name, id) {
  const [layer, fields] = layers[name]
  const master = layer === 0
  return {
    method: 'GET',
    url:
      'https://maps.civ.quest/arcgis/rest/services/Hanover/Public/FeatureServer/' +
      layer +
      '/query',
    multiValueQueryString: {
      where: ["GPIN='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['false'],
      ...(master ? { returnCentroid: ['true'], outSR: ['4326'] } : {}),
      resultRecordCount: [master ? '2' : '500'],
      f: ['json'],
    },
  }
}
function validRows(name, id, d) {
  if (!valid(id) || d?.error || d?.exceededTransferLimit || !Array.isArray(d?.features))
    return false
  const master = layers[name][0] === 0
  if (
    master ? d.features.length !== 1 || d.spatialReference?.wkid !== 4326 : d.features.length >= 500
  )
    return false
  const fields = layers[name][1].split(',')
  return d.features.every((f) => {
    const a = f?.attributes
    return (
      a?.GPIN === id &&
      (!master || a.GPIN_1 === id) &&
      typeof a.PARCELID === 'string' &&
      /^\d+$/.test(a.PARCELID) &&
      Object.keys(a).length === fields.length &&
      fields.every((k) => Object.hasOwn(a, k))
    )
  })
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
class Invalid extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
function requireFact(ok, code) {
  if (!ok) throw new Invalid(code)
}
function clean(v) {
  requireFact(v == null || typeof v === 'string', 'INVALID_TEXT_FIELD')
  return (v ?? '').trim().replace(/\s+/g, ' ')
}
const upper = (v) => clean(v).toUpperCase()
function address(line) {
  const unit = / (?:#\s*|(?:UNIT|APT|STE|SUITE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift()
  const dir = /^(?:[NS][EW]?|[EW])$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const types = {
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    LANE: 'Ln',
    COURT: 'Ct',
    AVENUE: 'Ave',
    BOULEVARD: 'Blvd',
    TRAIL: 'Trl',
    CIRCLE: 'Cir',
    HIGHWAY: 'Hwy',
    PARKWAY: 'Pkwy',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    CROSSING: 'Xing',
    SQUARE: 'Sq',
    POINT: 'Pt',
    TRACE: 'Trce',
    RIDGE: 'Rdg',
    PIKE: 'Pike',
    WAY: 'Way',
    RUN: 'Run',
    LOOP: 'Loop',
    WALK: 'Walk',
    PATH: 'Path',
    PASS: 'Pass',
    MEWS: 'Mews',
  }
  const end = words.pop()
  const type = types[end] || Object.values(types).find((v) => v.toUpperCase() === end)
  const street = words.join(' ')
  const invalid =
    /\b(?:APT|UNIT|SUITE|STE|LOT|BOX|UNNAMED|TBD|UNKNOWN|UNASSIGNED|NONE|NULL|NO NAME|NO SITUS|NOT ASSIGNED|UNLOCATED|NO STREET|UNAVAILABLE|ADDRESS|REDACTED|TEST|UNK|NONAME)\b/
  requireFact(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^99999/.test(number) &&
      type &&
      /^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) &&
      /[A-Z]/.test(street) &&
      !invalid.test(street) &&
      !words.some((w) => dir.test(w)) &&
      (!unit || (!invalid.test(unit[1]) && !/^0+$/.test(unit[1]))),
    'INVALID_SITUS',
  )
  // Hanover County, Virginia is the publisher's jurisdiction. Only the parcel layer supplies city and ZIP.
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] ?? null,
    route_number: null,
    city_name: null,
    state_code: 'VA',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Hanover',
    country_code: 'US',
  }
}
const names = Object.keys(layers)
const temporary = {}
function read(ctx, archive) {
  const id = ctx.input.parcel?.parcel_identifier,
    key = archive.request_identifier,
    a = archive.assembly
  requireFact(
    valid(id) &&
      typeof key === 'string' &&
      a?.record_key === key &&
      a.dataset === 'assessments' &&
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
    let d
    try {
      d = JSON.parse(ctx.readCaptureBytes(n).toString())
    } catch {
      throw new Invalid('INVALID_JSON')
    }
    if ([429, 502, 503, 504].includes(d?.error?.code)) throw temporary
    requireFact(validRows(n, id, d), 'INVALID_LAYER_ROWS')
    result[n] = d.features
  }
  requireFact(
    result[names[1]].every((f) => f.attributes.PARCELID === result.master[0].attributes.PARCELID),
    'PARCEL_CONFLICT',
  )
  return result
}
function facts({ id, master }) {
  const m = master[0].attributes,
    g = master[0].centroid
  const line = upper(m.PROPERTYADDRESS),
    site = address(line)
  const city = upper(m.CITY),
    zip = clean(m.ZIP)
  requireFact(
    m.PARCELSTATUS === 'A' &&
      site.street_number === upper(m.HOUSENUMBER) &&
      [m.HOUSENUMBER, m.STREET, m.STREETSUFFIX].map(upper).filter(Boolean).join(' ') === line,
    'SITE_CONFLICT',
  )
  requireFact(
    /^[A-Z][A-Z '-]+$/.test(city) &&
      !/^(?:NONE|UNKNOWN|UNK|TBD|NULL|NA|UNASSIGNED)$/.test(city) &&
      /^23\d{3}(?:-\d{4})?$/.test(zip),
    'INVALID_LOCALITY',
  )
  site.city_name = city
  site.postal_code = zip.slice(0, 5)
  site.plus_four_postal_code = zip.slice(6) || null
  requireFact(
    Number.isFinite(g?.x) &&
      Number.isFinite(g.y) &&
      g.x > -78.2 &&
      g.x < -76.9 &&
      g.y > 37.4 &&
      g.y < 38.2,
    'INVALID_CENTROID',
  )
  const location = {
    longitude: g.x,
    latitude: g.y,
    township: null,
    range: null,
    section: null,
    block: clean(m.Block) || null,
    lot: clean(m.Lot) || null,
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: clean(m.LEGALDESC) || null,
  }
  if (clean(m.ZONING)) property.zoning = clean(m.ZONING)
  if (clean(m.SubdivisionDesc)) property.subdivision = clean(m.SubdivisionDesc)
  requireFact(
    [m.YEARBUILT, m.LIVINGAREA].every((v) => v == null || (Number.isSafeInteger(v) && v >= 0)),
    'INVALID_BUILDING_SUMMARY',
  )
  if (m.YEARBUILT > 1) {
    requireFact(
      Number.isInteger(m.YEARBUILT) &&
        m.YEARBUILT >= 1600 &&
        m.YEARBUILT <= new Date().getUTCFullYear() + 1,
      'INVALID_YEAR_BUILT',
    )
    property.property_structure_built_year = m.YEARBUILT
  }
  if (m.LIVINGAREA > 0) {
    requireFact(Number.isSafeInteger(m.LIVINGAREA) && m.LIVINGAREA >= 10, 'INVALID_AREA')
    property.livable_floor_area = String(m.LIVINGAREA)
  }
  return { site, location, property }
}
// Annual assessor snapshots, not charges. Preserve zero improvement amounts.
function records(f, data, ctx) {
  requireFact(data.key === data.id, 'INVALID_RECORD_KEY')
  const years = new Map()
  for (const [i, { attributes: a }] of data.valuations.entries()) {
    const y = a.FISCALYEAR
    requireFact(
      typeof y === 'string' &&
        /^\d{4}$/.test(y) &&
        y === a.FISCALYEARLABEL &&
        Number(y) >= 1800 &&
        Number(y) <= new Date().getUTCFullYear() + 1,
      'INVALID_YEAR',
    )
    const day = a.SAVEDATE
    requireFact(
      typeof day === 'string' &&
        /^\d{4}-\d\d-\d\d$/.test(day) &&
        Number.isFinite(Date.parse(day)) &&
        new Date(day).toISOString().slice(0, 10) === day &&
        day.slice(0, 4) === y,
      'INVALID_SAVE_DATE',
    )
    const values = [a.LANDVALUE, a.IMPROVEMENTVALUE, a.TOTALVALUE]
    requireFact(
      values.every(
        (v) => typeof v === 'string' && /^\d+$/.test(v) && Number.isSafeInteger(Number(v)),
      ),
      'INVALID_AMOUNT',
    )
    const [land, building, total] = values.map(Number)
    requireFact(land + building === total, 'VALUE_CONFLICT')
    const row = {
      tax_year: Number(y),
      property_land_amount: land,
      property_building_amount: building,
      property_assessed_value_amount: total,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    }
    const old = years.get(y)
    requireFact(!old || JSON.stringify(old.row) === JSON.stringify(row), 'AMBIGUOUS_ASSESSMENT')
    years.set(y, { i, row })
  }
  if (!years.size) return { outcome: ctx.skip('NO_VALUATIONS') }
  return { ...f, items: [...years.values()].sort((a, b) => a.row.tax_year - b.row.tax_year) }
}
async function publish({ emit, link, trace }, r) {
  for (const { row, i } of r.items) {
    const name = 'tax_' + row.tax_year
    for (const [k, field] of Object.entries({
      FISCALYEAR: 'tax_year',
      LANDVALUE: 'property_land_amount',
      IMPROVEMENTVALUE: 'property_building_amount',
      TOTALVALUE: 'property_assessed_value_amount',
    }))
      trace('valuations', i, k, name, field)
    await emit('tax', row, 'valuations', name)
    await link('property_has_tax', 'property', name)
    await link('tax_has_file', name, 'file_valuations')
  }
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
  for (const [k, field] of Object.entries({
    GPIN: 'parcel_identifier',
    LEGALDESC: 'property_legal_description_text',
    ZONING: 'zoning',
    SubdivisionDesc: 'subdivision',
    YEARBUILT: 'property_structure_built_year',
    LIVINGAREA: 'livable_floor_area',
  })) {
    if (r.property[field] != null) trace('master', 0, k, 'property', field)
  }
  for (const field of [
    'street_number',
    'street_name',
    'street_pre_directional_text',
    'street_post_directional_text',
    'street_suffix_type',
    'unit_identifier',
  ])
    if (r.site[field]) trace('master', 0, 'PROPERTYADDRESS', 'normalized_address', field)
  for (const [k, field] of [
    ['CITY', 'city_name'],
    ['ZIP', 'postal_code'],
    ['ZIP', 'plus_four_postal_code'],
  ])
    if (r.site[field]) trace('master', 0, k, 'normalized_address', field)
  for (const [k, field] of [
    ['Block', 'block'],
    ['Lot', 'lot'],
  ])
    if (r.location[field]) trace('master', 0, k, 'location', field)
  for (const [k, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('master', ['features', 0, 'centroid', k], { entity: 'location', field })
  for (const c of archive.captures) {
    const n = c.name
    await ctx.writeJson(req(n), c.request)
    await link('source_http_request_has_source_document', req(n), ctx.input.capture_documents[n])
  }
  await emit('property', r.property, 'master')
  await emit('normalized_address', r.site, 'master')
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', r.location, 'master')
  await link('property_has_location', 'property', 'location')
  for (const n of names) {
    await emit(
      'file',
      {
        name: 'Hanover County CivQuest ' + n,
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
