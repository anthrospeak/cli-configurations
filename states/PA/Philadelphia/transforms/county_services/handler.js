function check(ok, message) {
  if (!ok) throw new Error(message)
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const account = (v) => typeof v === 'string' && /^(?!0{9})\d{9}$/.test(v)
const unknown =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|VACANT|UNAVAILABLE|UNDEFINED|NONE|NULL|NO ADDRESS|NO SITUS|MISSING|PLACEHOLDER|NA|NOT ASSIGNED|NOT AVAILABLE|REDACTED|TBD|PENDING|WITHHELD|NO NAME)\b/
function site(raw, unit, zip) {
  const m = /^([1-9]\d*[A-Z]?(?:-\d+[A-Z]?)?) (.+?)(?: (?:#\s*|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
    clean(raw),
  )
  check(m && !unknown.test(m[2]), 'Missing or placeholder property street')
  const words = m[2].split(' ')
  const pre = words.length >= 3 && /^(N|S|E|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : null
  const tail = words.pop()
  const suffix =
    'St Ave Blvd Rd Dr Pkwy Ter Ln Way Pl Ct Cir Sq Aly Pike Hwy Walk Trl Row Plz Path Mews Mall Cres Pass Grn Run Park'
      .split(' ')
      .find((x) => x.toUpperCase() === tail)
  const name = words.join(' ')
  check(
    suffix &&
      /^[A-Z0-9 '-]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|STE|SUITE|BLDG|AND|ADDRESS|BOX|N|S|E|W)\b|\b(?:ST|AVE|RD|DR|BLVD) \d/.test(name),
    'Ambiguous street',
  )
  const u = clean(unit) || m[3] || null
  check(
    !u ||
      (/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(u) && !/^0+$/.test(u) && !unknown.test(u) && (!m[3] || m[3] === u)),
    'Conflicting unit',
  )
  const z = /^(191\d{2})(?:-?(\d{4}))?$/.exec(clean(zip))
  check(!clean(zip) || z, 'Invalid situs ZIP')
  return {
    street_number: m[1],
    street_name: name,
    street_pre_directional_text: pre,
    street_suffix_type: suffix,
    street_post_directional_text: null,
    unit_identifier: u,
    city_name: null,
    county_name: 'Philadelphia',
    state_code: 'PA',
    country_code: 'US',
    postal_code: z?.[1] || null,
    plus_four_postal_code: z?.[2] || null,
    route_number: null,
  }
}

const url =
  'https://services.arcgis.com/fLeGjb7u4uXqeF9q/arcgis/rest/services/PWD_PARCELS/FeatureServer/0/query'
const query = (id) => ({
  where: ["brt_id='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
function parcel(data, id) {
  check(
    account(id) && !data.error && !data.exceededTransferLimit && data.features?.length === 1,
    'Missing or ambiguous PWD parcel',
  )
  const f = data.features[0],
    r = f.attributes
  check(
    r.brt_id === id && r.num_brt === 1 && r.num_accounts === 1 && String(r.parcelid) === r.parcel_id,
    'Wrong or shared PWD parcel',
  )
  const address = site(r.address)
  const rings = f.geometry?.rings
  check(
    data.spatialReference?.wkid === 4326 &&
      rings?.length === 1 &&
      rings[0].length >= 4 &&
      JSON.stringify(rings[0][0]) === JSON.stringify(rings[0].at(-1)),
    'Missing or non-simple PWD geometry',
  )
  const polygon = rings[0].map(([longitude, latitude]) => {
    check(
      longitude > -75.4 && longitude < -74.9 && latitude > 39.8 && latitude < 40.2,
      'Invalid Philadelphia boundary',
    )
    return { longitude, latitude }
  })
  return { address, r, polygon }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function evidence(name, q) {
    const matches = caps.filter((c) => c.name === name)
    const req = matches[0]?.request
    const actual = req?.multiValueQueryString
    check(
      matches.length === 1 &&
        req.method === 'GET' &&
        req.url === url &&
        actual &&
        Object.keys(q).length === Object.keys(actual).length &&
        Object.keys(q).every((k) => JSON.stringify(actual[k]) === JSON.stringify(q[k])) &&
        input.capture_documents[name],
      'Capture does not match ' + name + ' query',
    )
    const ref = 'source_http_request_' + name
    await writeJson(ref, req)
    await link('source_http_request_has_source_document', ref, input.capture_documents[name])
  }
  async function add(type, value, key = type, source = 'record') {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request_' + source)
  }

  function file(q, name) {
    return {
      name: name + '.json',
      original_url:
        url +
        '?' +
        Object.entries(q)
          .map(
            ([k, [v]]) =>
              k + '=' + encodeURIComponent(v).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)),
          )
          .join('&'),
    }
  }

  const data = JSON.parse(await readCapture('record'))
  const id = data.features?.[0]?.attributes?.brt_id
  const { address, r, polygon } = parcel(data, id)
  check(caps.length === 1, 'Unexpected capture count')
  await evidence('record', query(id))
  async function attach(type, value, key = type, source = 'record') {
    await add(type, value, key, source)
    await link('property_has_' + (type === 'normalized_address' ? 'address' : type), 'property', key)
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }

  const personDefaults = {
    birth_date: null,
    first_name: null,
    last_name: null,
    middle_name: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
  const lotDefaults = {
    lot_type: null,
    lot_length_feet: null,
    lot_width_feet: null,
    lot_area_sqft: null,
    landscaping_features: null,
    view: null,
    fencing_type: null,
    fence_height: null,
    fence_length: null,
    driveway_material: null,
    driveway_condition: null,
    lot_condition_issues: null,
  }
  const structureDefaults = {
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

  const desc = clean(r.bldg_desc)
  const attachment = /^ROW\b/.test(desc)
    ? 'Attached'
    : /^(?:S\/D|SEMI[ \/]DET)\b/.test(desc)
      ? 'SemiDetached'
      : /^DET\b/.test(desc)
        ? 'Detached'
        : null
  if (/^ROW\b/.test(desc)) property.structure_form = 'TownhouseRowhouse'
  if (address.unit_identifier && /\bCONDO\b/.test(desc)) {
    property.property_type = 'Condominium'
    property.ownership_estate_type = 'Condominium'
  }

  const title = 'PWD parcel'
  const owners = [r.owner1, r.owner2],
    area = r.gross_area
  const stories = Number(/\b(\d+)\s*(?:STY|S)\b/.exec(desc)?.[1])
  if (stories > 0) property.build_status = 'Improved'
  if (/^VAC(?:ANT)? LAND\b/.test(desc)) property.build_status = 'VacantLand'
  if (/^VAC(?:ANT)? LAND RES\b/.test(desc)) property.property_usage_type = 'Residential'
  if (/^(COM[. ]|STORE\b)/.test(desc)) property.property_usage_type = 'Commercial'
  await add('property', property)
  await attach('normalized_address', address)
  await attach('file', file(query(id), title + ' ' + id))

  await attach('parcel', { parcel_identifier: id })
  const positive = (n) => Number.isSafeInteger(n) && n > 0
  if (positive(area)) {
    const lot = { ...lotDefaults, lot_area_sqft: area, lot_size_acre: area / 43560 }
    if (positive(r.frontage)) lot.lot_length_feet = r.frontage
    if (positive(r.depth)) lot.lot_width_feet = r.depth
    await attach('lot', lot)
  }
  if (stories > 0 || attachment) {
    const structure = { ...structureDefaults, attachment_type: attachment }
    if (stories > 0) structure.number_of_stories = stories
    await attach('structure', structure)
  }
  for (const [index, owner] of owners.entries()) {
    const name = clean(owner)
    if (!name || unknown.test(name) || owners.slice(0, index).some((o) => clean(o) === name)) continue
    if (/\b(?:LLC|INC|CORP|CORPORATION|COMPANY|LP|LLP|LTD|SVCS)\.?$/.test(name)) {
      const key = 'company_' + (index + 1)
      await add('company', { name, sunbiz_document_number: null }, key)
      await link('company_has_property', key, 'property')
    } else if (
      /^[A-Z'-]+ [A-Z'-]+(?: [A-Z])?$/.test(name) &&
      !/\b(?:TR|TRUST|CO|CITY|BANK|CHURCH|ASSOCIATES|PARTNERS|ESTATE|HOLDINGS|PROPERTIES|GROUP|INVESTMENTS|LLC|INC|ASSN|ET|AL|JR|SR|AUTHORITY|HOUSING|UNIVERSITY|SCHOOL|REALTY|MANAGEMENT|FOUNDATION|DEVELOPMENT|PHILADELPHIA)\b/.test(
        name,
      )
    ) {
      const [last_name, first_name, middle_name = null] = name
        .toLowerCase()
        .replace(/\b[a-z]/g, (c) => c.toUpperCase())
        .split(' ')
      const key = 'person_' + (index + 1)
      await add('person', { ...personDefaults, first_name, last_name, middle_name }, key)
      await link('person_has_property', key, 'property')
    }
  }

  const location = { township: null, range: null, section: null, block: null }
  if (r.lat != null || r.lng != null) {
    check(
      Number.isFinite(r.lat) &&
        Number.isFinite(r.lng) &&
        r.lat > 39.8 &&
        r.lat < 40.2 &&
        r.lng > -75.4 &&
        r.lng < -74.9,
      'Invalid Philadelphia point',
    )
    location.latitude = r.lat
    location.longitude = r.lng
  }
  await attach('location', location)

  await add('geometry', { polygon })
  await link('parcel_has_geometry', 'parcel', 'geometry')
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
