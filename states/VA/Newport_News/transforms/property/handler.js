// City of Newport News GeoHub, Parcels and Address Points. Request no
// owner, correspondence, taxpayer link or unallocated price fields.
const layers = {
  parcels: [
    'Parcel',
    'PARCELID,SITEADDRESS,PRPRTYDSCRP,SUBDIVDSCRP,ZONE,USEDSCRP,CLASSDSCRP,RESYRBLT,RESSTRTYP,FLOORCOUNT,LIVUNIT,LATITUDE,LONGITUDE,CNTLNDVAL,CNTIMPVAL,LASTSALEDATE,DEED',
  ],
  sites: [
    'Address',
    'PARCELID,FULLADDR,ADDRNUM,UNITTYPE,UNITID,MUNICIPALITY,ZIP5,ZIP4,STATUS,ROADPREDIR,ROADNAME,ROADTYPE,ROADPOSTDIR',
  ],
}
const valid = (id) => typeof id === 'string' && /^[0-9]{9}$/.test(id) && !/^0+$/.test(id)
function request(name, id) {
  const [service, fields] = layers[name]
  return {
    method: 'GET',
    url: 'https://maps.nnva.gov/gis/rest/services/Operational/' + service + '/MapServer/0/query',
    multiValueQueryString: {
      where: ["PARCELID='" + id + "'"],
      outFields: [fields],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  }
}
// A second site or parcel row is ambiguous even with the same APN.
function row(name, id, d) {
  if (
    !valid(id) ||
    d?.error ||
    d?.exceededTransferLimit ||
    !Array.isArray(d?.features) ||
    d.features.length !== 1
  )
    return null
  const a = d.features[0]?.attributes,
    keys = layers[name][1].split(',')
  if (
    a?.PARCELID !== id ||
    Object.keys(a).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(a, k))
  )
    return null
  return a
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
function read(ctx, archive) {
  const id = ctx.input.parcel?.parcel_identifier,
    a = archive.assembly
  requireFact(
    valid(id) &&
      archive.request_identifier === id &&
      a?.record_key === id &&
      a.dataset === 'parcel' &&
      a.assembler === 'by_parcel' &&
      Array.isArray(a.sources) &&
      a.sources.length === names.length,
    'INVALID_ASSEMBLY',
  )
  const result = {}
  for (const c of archive.captures) {
    const n = c.name,
      src = a.sources.find((s) => s?.source_id === n),
      p = c.provenance
    requireFact(
      src &&
        p?.kind === 'capture' &&
        p.source_id === n &&
        c.type === 'json' &&
        p.original_name === n &&
        typeof src.key === 'string' &&
        src.key.trim() &&
        p.input_key === src.key &&
        /^[a-f0-9]{64}$/.test(src.sha256) &&
        p.input_sha256 === src.sha256 &&
        matches(p.original_request, n, id) &&
        matches(c.request, n, id) &&
        c.path === 'captures/' + n + '.json' &&
        p.original_path === c.path,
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
    result[n] = row(n, id, d)
    requireFact(result[n], 'INVALID_LAYER_ROWS')
  }
  return result
}
function clean(v) {
  requireFact(v == null || (typeof v === 'string' && !/[\r\n]/.test(v)), 'INVALID_FIELD')
  return (v ?? '').trim().replace(/\s+/g, ' ')
}
const upper = (v) => clean(v).toUpperCase()
function facts({ parcels: p, sites: s }) {
  const [number, pre, street, type, post, unitType, unit, city, zip, plus] = [
    s.ADDRNUM,
    s.ROADPREDIR,
    s.ROADNAME,
    s.ROADTYPE,
    s.ROADPOSTDIR,
    s.UNITTYPE,
    s.UNITID,
    s.MUNICIPALITY,
    s.ZIP5,
    s.ZIP4,
  ].map(upper)
  const line =
    [number, pre, street, type, post].filter(Boolean).join(' ') +
    (unit ? ', ' + unitType + ' ' + unit : '')
  requireFact(
    upper(s.STATUS) === 'CURRENT' && line === upper(s.FULLADDR) && line === upper(p.SITEADDRESS),
    'SITE_CONFLICT',
  )
  const suffix = type.charAt(0) + type.slice(1).toLowerCase()
  const direction = /^(?:[NS][EW]?|[EW])$/
  requireFact(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^99999/.test(number) &&
      /^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) &&
      /[A-Z]/.test(street) &&
      !/\b(?:N|S|W|E|NW|NE|SE|SW|UNKNOWN|REDACTED|UNAVAILABLE|NOT ASSIGNED|UNLOCATED|UNADDRESSED|NONAME|TEST|TBD|NONE|NULL|UNASSIGNED|P[.]? ?O[.]? BOX|APT|UNIT|SUITE|STE|LOT|NO NAME|UNNAMED)\b/.test(
        street,
      ) &&
      (!pre || direction.test(pre)) &&
      (!post || direction.test(post)) &&
      /^(?:Ave|Blvd|Cir|Ct|Cv|Dr|Hwy|Ln|Loop|Pkwy|Pl|Pt|Rd|Run|Sq|St|Ter|Trl|Way|Walk|Xing|Path|Park|Rdg|Vw|Trce|Bnd|Crk|Mews|Plz|Lndg|Holw|Pass|Gln|Grv|Isle|Cres|Pike|Lk|Row|Vis|Bch)$/.test(
        suffix,
      ) &&
      ((!unit && !unitType) ||
        (/^(UNIT|APT|STE|SUITE)$/.test(unitType) &&
          /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) &&
          !/^(?:0+|NONE|UNIT|APT|TBD|UNKNOWN|NULL)$/.test(unit))) &&
      city === 'NEWPORT NEWS' &&
      /^236\d\d$/.test(zip) &&
      (!plus || /^\d{4}$/.test(plus)),
    'INVALID_SITUS',
  )
  const site = {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre || null,
    street_suffix_type: suffix,
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    route_number: null,
    city_name: city,
    state_code: 'VA',
    postal_code: zip,
    plus_four_postal_code: plus || null,
    county_name: 'Newport News city',
    country_code: 'US',
  }
  const x = p.LONGITUDE,
    y = p.LATITUDE
  requireFact(
    Number.isFinite(x) && Number.isFinite(y) && x > -76.64 && x < -76.37 && y > 36.95 && y < 37.23,
    'INVALID_POINT',
  )
  const location = {
    longitude: x,
    latitude: y,
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
  }
  const legal = clean(p.PRPRTYDSCRP),
    use = upper(p.USEDSCRP),
    cls = upper(p.CLASSDSCRP)
  const condo = use === 'CONDOMINIUM'
  if (condo) {
    const found = /^UNIT ([A-Z0-9-]+)$/i.exec(legal)
    requireFact(unit && (!found || upper(found[1]) === unit), 'CONDO_UNIT_CONFLICT')
  }
  const property = {
    parcel_identifier: p.PARCELID,
    property_type: condo ? 'Unit' : 'LandParcel',
    property_legal_description_text: legal || null,
  }
  if (condo) property.ownership_estate_type = 'Condominium'
  if (clean(p.ZONE)) property.zoning = clean(p.ZONE)
  const sub = clean(p.SUBDIVDSCRP)
  if (sub && !/^WARD \d+$/i.test(sub)) property.subdivision = sub
  if (cls.startsWith('RESIDENTIAL ')) property.property_usage_type = 'Residential'
  if (use === 'SINGLE FAMILY DETACHED') property.structure_form = 'SingleFamilyDetached'
  if (p.RESYRBLT != null && p.RESYRBLT !== 0) {
    requireFact(
      Number.isInteger(p.RESYRBLT) &&
        p.RESYRBLT >= 1600 &&
        p.RESYRBLT <= new Date().getUTCFullYear() + 1,
      'INVALID_BUILD_YEAR',
    )
    property.property_structure_built_year = p.RESYRBLT
  }
  if (p.LIVUNIT != null && p.LIVUNIT !== 0) {
    requireFact(Number.isInteger(p.LIVUNIT) && p.LIVUNIT > 0, 'INVALID_UNIT_COUNT')
    property.number_of_units = p.LIVUNIT
  }
  return { site, location, property }
}
function select(p) {
  const style = clean(p.RESSTRTYP),
    floors = p.FLOORCOUNT
  requireFact(floors == null || (Number.isInteger(floors) && floors >= 0), 'INVALID_FLOORS')
  const structure = Object.fromEntries(
    'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators'
      .split(' ')
      .map((k) => [k, null]),
  )
  if (floors) structure.number_of_stories = floors
  if (upper(p.USEDSCRP) === 'SINGLE FAMILY DETACHED') structure.attachment_type = 'Detached'
  if (
    ['Colonial', 'Ranch', 'Victorian', 'Contemporary', 'Craftsman', 'Tudor', 'Farmhouse'].includes(
      style,
    )
  )
    structure.architectural_style_type = style
  return { structure }
}
async function publish({ emit, link, trace }, r) {
  trace('parcels', 'PARCELID', 'parcel', 'parcel_identifier')
  await emit('parcel', { parcel_identifier: r.property.parcel_identifier }, 'parcels')
  await link('property_has_parcel', 'property', 'parcel')
  trace('parcels', 'LATITUDE', 'geometry', 'latitude')
  trace('parcels', 'LONGITUDE', 'geometry', 'longitude')
  await emit(
    'geometry',
    { latitude: r.location.latitude, longitude: r.location.longitude },
    'parcels',
  )
  await link('parcel_has_geometry', 'parcel', 'geometry')
  if (Object.values(r.structure).some((v) => v !== null)) {
    for (const [k, f] of Object.entries({
      FLOORCOUNT: 'number_of_stories',
      USEDSCRP: 'attachment_type',
      RESSTRTYP: 'architectural_style_type',
    }))
      if (r.structure[f]) trace('parcels', k, 'structure', f)
    await emit('structure', r.structure, 'parcels')
    await link('property_has_structure', 'property', 'structure')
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
  let r
  try {
    const data = read(ctx, archive)
    r = { ...facts(data), ...select(data.parcels, ctx) }
  } catch (e) {
    if (e === temporary) return ctx.retry('GIS_UNAVAILABLE')
    if (e instanceof Invalid) return ctx.reject(e.code)
    throw e
  }
  if (Object.hasOwn(r, 'outcome')) return r.outcome
  const trace = (n, k, entity, field) =>
    ctx.map(n, ['features', 0, 'attributes', k], { entity, field })
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to })
  const req = (n) => 'source_http_request_' + n
  async function emit(type, value, n, key = type) {
    await ctx.writeJson(key, value)
    await link(type + '_has_source_http_request', key, req(n))
  }
  for (const [k, field] of Object.entries({
    PARCELID: 'parcel_identifier',
    PRPRTYDSCRP: 'property_legal_description_text',
    ZONE: 'zoning',
    SUBDIVDSCRP: 'subdivision',
    CLASSDSCRP: 'property_usage_type',
    RESYRBLT: 'property_structure_built_year',
    LIVUNIT: 'number_of_units',
  })) {
    if (r.property[field] != null) trace('parcels', k, 'property', field)
  }
  trace(
    'parcels',
    r.property.property_type === 'Unit' ? 'USEDSCRP' : 'PARCELID',
    'property',
    'property_type',
  )
  for (const field of ['structure_form', 'ownership_estate_type'])
    if (r.property[field]) trace('parcels', 'USEDSCRP', 'property', field)
  for (const [k, field] of Object.entries({
    ADDRNUM: 'street_number',
    ROADPREDIR: 'street_pre_directional_text',
    ROADNAME: 'street_name',
    ROADTYPE: 'street_suffix_type',
    ROADPOSTDIR: 'street_post_directional_text',
    UNITID: 'unit_identifier',
    MUNICIPALITY: 'city_name',
    ZIP5: 'postal_code',
    ZIP4: 'plus_four_postal_code',
  }))
    if (r.site[field]) trace('sites', k, 'normalized_address', field)
  trace('parcels', 'LATITUDE', 'location', 'latitude')
  trace('parcels', 'LONGITUDE', 'location', 'longitude')
  for (const c of archive.captures) {
    await ctx.writeJson(req(c.name), c.request)
    await link(
      'source_http_request_has_source_document',
      req(c.name),
      ctx.input.capture_documents[c.name],
    )
  }
  await emit('property', r.property, 'parcels')
  await emit('normalized_address', r.site, 'sites')
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', r.location, 'parcels')
  await link('property_has_location', 'property', 'location')
  for (const n of names) {
    const name = 'City of Newport News GIS ' + layers[n][0]

    await emit(
      'file',
      { name, original_url: href(request(n, r.property.parcel_identifier)), file_format: null },
      n,
      n === 'parcels' ? 'file_1' : 'file_2',
    )
    await link('property_has_file', 'property', n === 'parcels' ? 'file_1' : 'file_2')
  }
  await publish({ emit, link, trace }, r)
}
