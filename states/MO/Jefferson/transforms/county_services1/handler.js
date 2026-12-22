const clean = (s) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : '')
const valid = (id) => typeof id === 'string' && /^(?!0+$)\d{14}(?:\d{2})?$/.test(id)
function mask(id) {
  return id.replace(
    /^(..)(.)(.)(..)(.)(.)(...)(...)(..)?$/,
    (_, a, b, c, d, e, f, g, h, i) =>
      a + '-' + b + '.' + c + '-' + d + '.' + e + '-' + f + '-' + g + '-' + h + (i ? '.' + i : ''),
  )
}
function site(line, city, zip, legal, classification) {
  const bad =
    /\b(UNKNOWN|UNK|NONE|TBD|UNASSIGNED|REDACTED|VACANT|NULL|NA|UNAVAILABLE|PENDING|TEMPORARY|UNNAMED|WITHHELD|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|ADDRESS|TEST|NO NAME|PO BOX|P O BOX|MULTIPLE|VARIOUS|CONFIDENTIAL|MISSING|X+)\b/
  const m = /^([1-9]\d{0,5}[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
    clean(line).replaceAll('.', ''),
  )
  if (
    !m ||
    bad.test(m[0]) ||
    bad.test(city) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^63[06]\d\d(-\d{4})?$/.test(zip)
  )
    throw Error('Missing or placeholder situs')
  const words = m[2].split(' '),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words.at(-1)) && words.length > 2 ? words.pop() : null
  const types =
    'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Lndg Park Pkwy Pl Rd Rdg Run Sq St Ter Trl Way Xing Pt Path Trce Hts Grv Gln Holw Crk'.split(
      ' ',
    )
  const full = {
    ROAD: 'RD',
    STREET: 'ST',
    LANE: 'LN',
    DRIVE: 'DR',
    CIRCLE: 'CIR',
    COURT: 'CT',
    TRAIL: 'TRL',
    AVENUE: 'AVE',
    PLACE: 'PL',
    LANDING: 'LNDG',
  }
  const last = words.at(-1),
    suffix = types.find((t) => t.toUpperCase() === (full[last] || last))
  if (suffix) words.pop()
  const name = words.join(' ')
  const route =
    /^(?:OLD )?(?:STATE |US |MO )?(?:ROAD|HWY|HIGHWAY|ROUTE) (\d+[A-Z]?|[A-Z]{1,2})$/.exec(name)
  if (
    (!suffix && !route) ||
    !/[A-Z]/.test(name) ||
    !/^[-A-Z0-9 ']+$/.test(name) ||
    /\b(LOT|UNIT|APT|STE|SUITE|BLDG|AND|OR|FL|FLOOR|DR|RD|CT|LN|AVE|BLVD|STREET|DRIVE|N|NE|E|SE|S|SW|W|NW)\b/.test(
      name,
    ) ||
    (!route && /\b\d+\b/.test(name))
  )
    throw invalidSourceRecord;
  let unit = m[3] || null
  if (/^CONDO/.test(classification) || /\bCONDO(?:MINIUM)?\b/.test(legal)) {
    const units = [...legal.matchAll(/\bUNIT\s+([A-Z0-9-]+)\b/g)]
    const bldg = /\bBLDG (\d+)\b/.exec(legal)?.[1]
    if (units.length !== 1 || /\bUNITS\b|\bUNIT [A-Z0-9-]+ (?:&|AND|THRU) /.test(legal))
      throw Error('Ambiguous condominium unit')
    const code = units[0][1],
      letter = /[A-Z]$/.exec(m[1])?.[0]
    if ((unit && unit !== code) || (letter && letter !== code && (!bldg || bldg + letter !== code)))
      throw invalidSourceRecord;
    unit = code
  }
  if (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit)))
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: route?.[1] || null,
    unit_identifier: unit,
    city_name: city || null,
    state_code: 'MO',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    county_name: 'Jefferson',
    country_code: 'US',
  }
}
// Jefferson County Assessor, GIS Division / Mapping Dept, Tax Parcels layer 2.
const url =
  'https://services1.arcgis.com/Ur3TPhgM56qvxaar/arcgis/rest/services/Tax_Parcels/FeatureServer/2/query'
function query(id) {
  return {
    where: ["parcel='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function feature(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw invalidSourceRecord;
  const { attributes: a, geometry } = data.features[0]
  if (
    a.parcel !== id ||
    a.ParcelID !== id ||
    clean(a.formatted_parcel).replace(/\.$/, '') !== mask(id)
  )
    throw invalidSourceRecord;
  const classification = clean(a.prop_class),
    legal = clean(a.legal_desc)
  const m = /^(.+) (\d{5}(?:-\d{4})?)$/.exec(clean(a.Situs))
  if (!m || !legal) throw Error('Missing physical street, ZIP or legal description')
  // CityDesc denotes a taxing municipality. Owner fields are mailing only.
  const address = site(m[1], null, m[2], legal, classification)
  const str = [a.Sect, a.township, a.range].map(clean).join(' ')
  if (!geometry?.rings?.length) throw invalidSourceRecord;
  return { a, geometry, view: { address, legal, classification, str } }
}
function output(h, id) {
  if (
    !valid(id) ||
    [h.input.parcel?.parcel_identifier, h.input.captures.request_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  let n = 0
  const link = (type, from, to) => h.writeRelationship({ type, from, to, name: 'link_' + ++n })
  async function source(c) {
    const key = c.name === 'parcel' ? 'source_http_request' : 'source_http_request_' + c.name
    const doc = h.input.capture_documents?.[c.name]
    if (!doc) throw Error('Missing source document')
    await h.writeJson(key, c.request)
    await link('source_http_request_has_source_document', key, doc)
    return key
  }
  async function put(type, data, key = type, req = 'source_http_request') {
    await h.writeJson(key, data)
    await link(type + '_has_source_http_request', key, req)
    return key
  }
  async function attach(type, data, rel = 'property_has_' + type, key = type, req) {
    await put(type, data, key, req)
    await link(rel, 'property', key)
    return key
  }
  async function property({ address, legal, classification, str }, built) {
    const condo = /^CONDO/.test(classification)
    const p = {
      parcel_identifier: id,
      property_type: condo ? 'Condominium' : 'LandParcel',
      property_legal_description_text: legal,
    }
    const usage = /^(RESIDENTIAL|AGRICULTURAL|INDUSTRIAL|COMMERCIAL)$/.exec(classification)?.[1]
    if (usage) p.property_usage_type = usage[0] + usage.slice(1).toLowerCase()
    if (condo) p.ownership_estate_type = 'Condominium'
    if (built) {
      p.property_structure_built_year = built
      p.build_status = 'Improved'
    }
    const sub = /^(.+?) (?:LOT [A-Z0-9-]+|BLDG \d+ UNIT [A-Z0-9-]+)$/.exec(legal)?.[1]
    if (sub && !/\b(?:LOT|PT|PART|SEC|SURVEY|TR|TRACT|AC|EXC|EXCEPT)\b/.test(sub))
      p.subdivision = sub
    await put('property', p)
    const [section, township, range] = /^\d+ \d+ \d+$/.test(str)
      ? str.split(' ')
      : [null, null, null]
    await attach('location', {
      section,
      township,
      range,
      block: /\b(?:BLOCK|BLK) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
      lot: /\bLOT ([A-Z0-9-]+)$/.exec(legal)?.[1] || null,
    })
    await attach('normalized_address', address, 'property_has_address')
  }
  return { source, put, link, attach, property, id }
}
async function lot(out, acres) {
  await out.attach('parcel', { parcel_identifier: out.id })
  if (!Number.isFinite(acres) || acres < 0) throw Error('Invalid acreage')
  if (acres > 0)
    await out.attach('lot', {
      lot_area_sqft: Math.round(acres * 43560),
      lot_size_acre: acres,
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
}
async function owner(out, raw, idx, req) {
  const name = raw.replace(/,$/, '').trim()
  if (/^[\w '.-]+ (?:LLC|INC|LP|CORP|LTD)\.?$/.test(name)) {
    return out.put('company', { name, sunbiz_document_number: null }, 'company_' + idx, req)
  }
  const m = /^([A-Z][A-Z'-]+), ([A-Z][A-Z'-]+)(?: ([A-Z]+))?$/.exec(name)
  if (
    !m ||
    /\b(?:TRUST|TRUSTEE|TRS|TR|ESTATE|REVOCABLE|IRREVOCABLE|ET AL|ETAL|JR|SR|III|II|IV|INC|LLC|LTD|CORP|BANK|FAMILY|DECEASED|LIVING)\b/.test(
      name,
    )
  )
    return null
  const title = (v) => (v ? v.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : null)
  return out.put(
    'person',
    {
      first_name: title(m[2]),
      last_name: title(m[1]),
      middle_name: title(m[3]),
      prefix_name: null,
      suffix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
    'person_' + idx,
    req,
  )
}
async function mapPreparedRecord(h) {
  const [c, ...extra] = h.input.captures.captures
  const req = c.request,
    q = req.multiValueQueryString
  const id = /^parcel='(\d+)'$/.exec(q?.where?.[0])?.[1]
  const expected = query(id)
  if (
    extra.length ||
    c.name !== 'parcel' ||
    req.method !== 'GET' ||
    req.url !== url ||
    req.body != null ||
    !valid(id) ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(expected[k]) !== JSON.stringify(q[k]))
  )
    throw invalidSourceRecord;
  const { a, geometry, view } = feature(JSON.parse(await h.readCapture('parcel')), id)
  const out = output(h, id)
  await out.source(c)
  // The county popup separately labels this tax district as Municipality.
  const municipality = clean(a.CityDesc)
  if (
    /^[A-Z][A-Z '-]+$/.test(municipality) &&
    !/^(?:UNINCORPORATED|UNKNOWN|NONE|N A|NOT APPLICABLE)$/.test(municipality)
  )
    view.address.municipality_name = municipality
  await out.property(view)
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) =>
          k + '=' + encodeURIComponent(v[0]).replaceAll('*', '%2A').replaceAll("'", '%27'),
      )
      .join('&')
  await out.attach('file', {
    original_url: href,
    name: 'Jefferson County Assessor GIS Division / Mapping Dept, parcel ' + id,
  })
  await lot(out, a.calc_acres)
  // A single polygon cannot express holes or disconnected tracts.
  if (geometry.rings.length === 1) {
    const polygon = geometry.rings[0].map(([longitude, latitude]) => {
      if (
        !Number.isFinite(longitude) ||
        !Number.isFinite(latitude) ||
        longitude < -91 ||
        longitude > -90 ||
        latitude < 37.9 ||
        latitude > 38.6
      )
        throw invalidSourceRecord;
      return { longitude, latitude }
    })
    if (polygon.length < 4 || JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1)))
      throw Error('Incomplete parcel boundary')
    await out.put('geometry', { polygon })
    await out.link('parcel_has_geometry', 'parcel', 'geometry')
  }
  if (view.classification === 'CONDO ONE COMMON WALL')
    await out.attach('structure', { ...emptyStructure, attachment_type: 'SemiDetached' })
  const deed = {}
  for (const [field, v] of [
    ['instrument_number', a.deed_document],
    ['book', a.deed_book],
    ['page', a.deed_page],
  ])
    if (clean(v) && !/^0+$/.test(clean(v))) deed[field] = clean(v)
  if (Object.keys(deed).length) {
    await out.put('deed', deed)
    await out.link('deed_has_file', 'deed', 'file')
  }
  const key = await owner(out, clean(a.owner_name), 0)
  if (key) await out.link(key.split('_')[0] + '_has_property', key, 'property')
}

const emptyStructure = {
  architectural_style_type: null,
  attachment_type: null,
  exterior_wall_material_primary: null,
  exterior_wall_material_secondary: null,
  exterior_wall_condition: null,
  exterior_wall_insulation_type: null,
  flooring_material_primary: null,
  flooring_material_secondary: null,
  subfloor_material: null,
  flooring_condition: null,
  interior_wall_structure_material: null,
  interior_wall_surface_material_primary: null,
  interior_wall_surface_material_secondary: null,
  interior_wall_finish_primary: null,
  interior_wall_finish_secondary: null,
  interior_wall_condition: null,
  roof_covering_material: null,
  roof_underlayment_type: null,
  roof_structure_material: null,
  roof_design_type: null,
  roof_condition: null,
  roof_age_years: null,
  gutters_material: null,
  gutters_condition: null,
  roof_material_type: null,
  foundation_type: null,
  foundation_material: null,
  foundation_waterproofing: null,
  foundation_condition: null,
  ceiling_structure_material: null,
  ceiling_surface_material: null,
  ceiling_insulation_type: null,
  ceiling_height_average: null,
  ceiling_condition: null,
  exterior_door_material: null,
  interior_door_material: null,
  window_frame_material: null,
  window_glazing_type: null,
  window_operation_type: null,
  window_screen_material: null,
  primary_framing_material: null,
  secondary_framing_material: null,
  structural_damage_indicators: null,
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
