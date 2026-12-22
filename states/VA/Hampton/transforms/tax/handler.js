// Hampton permits public searches by land record serial number (IT-036).
// Do not project owner, mailing, grantor or unallocated consideration fields.
const layers = {
  master: [
    'Layers/MapServer/5',
    'LRSNum,LRSN,PIN,AppStat,LocAddr,LocCity,LocState,LocZip,PCDesc,ZoneDesc,Legal1,Legal2,Legal3,LegalAc',
  ],
  sites: [
    'Layers/MapServer/1',
    'GISLRSN,FullAdd,ADDRESS,SUB_ADD,DIRECTION,NAME,TYPE_ABBR,CITY,STATE,ZIP',
  ],
  buildings: ['Layers/MapServer/3', 'LRSNum,LRSN,PIN,YrBuilt,ImpStat'],
  valuations: [
    'Web/CQ_RealEstate_Tables/MapServer/5',
    'lrsn,FiscalYear,EffDate,eff_year,val_seq_no,Land,Impr,Total',
  ],
}
const valid = (id) =>
  typeof id === 'string' && /^[0-9]{1,10}$/.test(id) && !/^0+$/.test(id) && Number(id) <= 2147483647
function request(name, id) {
  const [path, fields] = layers[name]
  const key = fields.split(',')[0]
  const site = name === 'sites'
  return {
    method: 'GET',
    url: 'https://webgis3.hampton.gov/server/rest/services/' + path + '/query',
    multiValueQueryString: {
      where: [key === 'lrsn' ? 'lrsn=' + id : key + "='" + id + "'"],
      outFields: [fields],
      returnGeometry: [String(site)],
      ...(site ? { outSR: ['4326'] } : {}),
      resultRecordCount: [site || name === 'master' ? '2' : '500'],
      f: ['json'],
    },
  }
}
function validRows(name, id, d) {
  if (!valid(id) || d?.error || d?.exceededTransferLimit || !Array.isArray(d?.features))
    return false
  const single = name === 'master' || name === 'sites'
  if (single ? d.features.length !== 1 : d.features.length >= 500) return false
  if (
    name === 'sites' &&
    (d.geometryType !== 'esriGeometryPoint' || d.spatialReference?.wkid !== 4326)
  )
    return false
  const fields = layers[name][1].split(',')
  return d.features.every((f) => {
    const a = f?.attributes
    if (!a || Object.keys(a).length !== fields.length || !fields.every((k) => Object.hasOwn(a, k)))
      return false
    if (fields[0] === 'lrsn') return a.lrsn === Number(id)
    if (fields[0] === 'GISLRSN') return a.GISLRSN === id
    return (
      a.LRSNum === id && a.LRSN === Number(id) && typeof a.PIN === 'string' && a.PIN.trim() !== ''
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
function read(ctx, archive) {
  const id = ctx.input.parcel?.parcel_identifier,
    key = archive.request_identifier,
    a = archive.assembly
  requireFact(
    valid(id) &&
      typeof key === 'string' &&
      a?.record_key === key &&
      a.dataset === 'parcel' &&
      key === id &&
      a.assembler === 'by_lrsn' &&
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
const temporary = {}
function clean(v) {
  requireFact(v == null || typeof v === 'string', 'INVALID_FIELD')
  return (v ?? '').trim().replace(/\s+/g, ' ')
}
const upper = (v) => clean(v).toUpperCase()
function facts({ id, master, sites, buildings }) {
  const m = master[0].attributes,
    s = sites[0].attributes,
    g = sites[0].geometry
  const [number, pre, street, type, unit, city, state, zip] = [
    s.ADDRESS,
    s.DIRECTION,
    s.NAME,
    s.TYPE_ABBR,
    s.SUB_ADD,
    s.CITY,
    s.STATE,
    s.ZIP,
  ].map(upper)
  const suffix = type.charAt(0) + type.slice(1).toLowerCase()
  const line = [number, pre, street, type, unit].filter(Boolean).join(' ')
  requireFact(
    m.AppStat === 'A' &&
      line === upper(s.FullAdd) &&
      line === upper(m.LocAddr) &&
      city === upper(m.LocCity) &&
      zip === upper(m.LocZip) &&
      state === upper(m.LocState),
    'SITE_CONFLICT',
  )
  requireFact(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^99999/.test(number) &&
      /^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) &&
      /[A-Z]/.test(street) &&
      !/\b(?:UNKNOWN|REDACTED|UNAVAILABLE|NOT ASSIGNED|UNLOCATED|UNADDRESSED|NONAME|TEST|TBD|NONE|NULL|UNASSIGNED|P[.]? ?O[.]? BOX|APT|UNIT|SUITE|STE|LOT|NO NAME|UNNAMED)\b/.test(
        street,
      ) &&
      (!pre || /^(?:[NS][EW]?|[EW])$/.test(pre)) &&
      /^(?:Ave|Blvd|Cir|Ct|Cv|Dr|Hwy|Ln|Loop|Pkwy|Pl|Pt|Rd|Run|Sq|St|Ter|Trl|Way|Walk|Xing|Path|Park|Rdg|Vw|Trce)$/.test(
        suffix,
      ) &&
      (!unit ||
        (/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) &&
          !/^(?:0+|NONE|UNIT|APT|TBD|UNKNOWN|NULL)$/.test(unit))) &&
      city === 'HAMPTON' &&
      state === 'VA' &&
      /^236\d\d$/.test(zip),
    'INVALID_SITUS',
  )
  requireFact(
    g?.x > -76.6 &&
      g.x < -76.1 &&
      g.y > 36.9 &&
      g.y < 37.2 &&
      Number.isFinite(g.x) &&
      Number.isFinite(g.y),
    'INVALID_POINT',
  )
  const site = {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre || null,
    street_suffix_type: suffix,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    state_code: state,
    postal_code: zip,
    plus_four_postal_code: null,
    county_name: 'Hampton city',
    country_code: 'US',
  }
  const location = {
    longitude: g.x,
    latitude: g.y,
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
  }
  const legal = [m.Legal1, m.Legal2, m.Legal3].map(clean).filter(Boolean).join(' ')
  const pc = upper(m.PCDesc)
  const property = {
    parcel_identifier: id,
    property_type: pc === 'CONDOMINIUM' ? 'Unit' : 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (clean(m.ZoneDesc)) property.zoning = clean(m.ZoneDesc)
  if (pc.startsWith('RESIDENTIAL ')) property.property_usage_type = 'Residential'
  const active = []
  for (const [i, { attributes: b }] of buildings.entries()) {
    requireFact(b.PIN === m.PIN, 'PIN_CONFLICT')
    if (b.ImpStat === 'A') active.push(i)
  }
  const index = active[0]
  if (active.length === 1) {
    const year = clean(buildings[index].attributes.YrBuilt)
    if (year && !/^0+$/.test(year)) {
      requireFact(
        /^\d{4}$/.test(year) &&
          Number(year) >= 1600 &&
          Number(year) <= new Date().getUTCFullYear() + 1,
        'INVALID_YEAR_BUILT',
      )
      property.property_structure_built_year = Number(year)
    }
  }
  const acreage = clean(m.LegalAc)
  requireFact(!acreage || /^\d+(?:\.\d+)?$/.test(acreage), 'INVALID_ACREAGE')
  return { site, location, property, index, acres: Number(acreage) }
}
// FiscalYear is the city's own label. Retain the latest effective assessment
// per fiscal year. Never infer another year's value or a tax bill.
function records(f, data, ctx) {
  const years = new Map(),
    byDate = new Map()
  for (const [i, { attributes: a }] of data.valuations.entries()) {
    const year = a.FiscalYear
    requireFact(
      Number.isInteger(year) &&
        year >= 1900 &&
        year <= new Date().getUTCFullYear() + 1 &&
        Number.isSafeInteger(a.EffDate) &&
        a.EffDate % 86400000 === 0 &&
        Math.abs(a.EffDate) < 8640000000000000,
      'INVALID_FISCAL_YEAR',
    )
    const day = new Date(a.EffDate).toISOString().slice(0, 10)
    requireFact(
      Number(day.replaceAll('-', '')) === a.eff_year &&
        day >= String(year - 1) + '-07-01' &&
        day <= year + '-06-30',
      'INVALID_EFFECTIVE_DATE',
    )
    requireFact(
      [a.Land, a.Impr, a.Total].every((v) => Number.isSafeInteger(v) && v >= 0) &&
        a.Land + a.Impr === a.Total,
      'INVALID_ASSESSMENT',
    )
    const row = {
      tax_year: year,
      property_land_amount: a.Land,
      property_building_amount: a.Impr,
      property_assessed_value_amount: a.Total,
      period_start_date: null,
      period_end_date: null,
      monthly_tax_amount: null,
    }
    const prev = years.get(year)
    if (byDate.has(day))
      requireFact(JSON.stringify(byDate.get(day)) === JSON.stringify(row), 'AMBIGUOUS_ASSESSMENT')
    byDate.set(day, row)
    if (!prev || prev.day < day) years.set(year, { i, day, row })
  }
  if (!years.size) return { outcome: ctx.skip('NO_VALUATIONS') }
  return { ...f, items: [...years.values()].sort((a, b) => a.day.localeCompare(b.day)) }
}
async function publish({ emit, link, trace }, r) {
  for (const { row, i } of r.items) {
    const name = 'tax_' + row.tax_year
    for (const [k, field] of Object.entries({
      FiscalYear: 'tax_year',
      Land: 'property_land_amount',
      Impr: 'property_building_amount',
      Total: 'property_assessed_value_amount',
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
    LRSNum: 'parcel_identifier',
    PCDesc: 'property_type',
    Legal1: 'property_legal_description_text',
    Legal2: 'property_legal_description_text',
    Legal3: 'property_legal_description_text',
    ZoneDesc: 'zoning',
  })) {
    if (r.property[field] && clean(data.master[0].attributes[k]))
      trace('master', 0, k, 'property', field)
  }
  if (r.property.property_usage_type)
    trace('master', 0, 'PCDesc', 'property', 'property_usage_type')
  if (r.property.property_structure_built_year)
    trace('buildings', r.index, 'YrBuilt', 'property', 'property_structure_built_year')
  for (const [k, field] of Object.entries({
    ADDRESS: 'street_number',
    DIRECTION: 'street_pre_directional_text',
    NAME: 'street_name',
    TYPE_ABBR: 'street_suffix_type',
    SUB_ADD: 'unit_identifier',
    CITY: 'city_name',
    STATE: 'state_code',
    ZIP: 'postal_code',
  }))
    if (r.site[field]) trace('sites', 0, k, 'normalized_address', field)
  trace('sites', 0, 'CITY', 'normalized_address', 'county_name')
  trace('sites', 0, 'STATE', 'normalized_address', 'country_code')
  for (const [k, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    ctx.map('sites', ['features', 0, 'geometry', k], { entity: 'location', field })
  for (const c of archive.captures) {
    const n = c.name
    await ctx.writeJson(req(n), c.request)
    await link('source_http_request_has_source_document', req(n), ctx.input.capture_documents[n])
  }
  await emit('property', r.property, 'master')
  if (r.property.property_structure_built_year)
    await link('property_has_source_http_request', 'property', req('buildings'))
  await emit('normalized_address', r.site, 'sites')
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', r.location, 'sites')
  await link('property_has_location', 'property', 'location')
  for (const n of names) {
    await emit(
      'file',
      {
        name: 'City of Hampton GIS ' + n,
        original_url: href(request(n, data.id)),
        file_format: null,
      },
      n,
      'file_' + n,
    )
    await link('property_has_file', 'property', 'file_' + n)
  }
  await publish({ emit, link, trace, map: ctx.map }, r)
}
