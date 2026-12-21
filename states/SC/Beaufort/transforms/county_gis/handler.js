// Beaufort County GIS, EnerGov "Parcels". City, State and ZIP apply to
// GisFile_MailingAdd. The parcel layer has no property city or postal code.
const endpoint =
  'https://gis.beaufortcountysc.gov/server/rest/services/EnerGov/MapServer/1/query'
const query = (id) => ({
  where: ["GisFile_PIN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
const pinPattern =
  /^[RMT]\d{3} [A-Z0-9]{3} [A-Z0-9]{3} [A-Z0-9]{4} [A-Z0-9]{4}$/
const clean = (x) =>
  typeof x === 'string' ? x.trim().replace(/\s+/g, ' ') : ''
const upper = (x) => clean(x).toUpperCase()
function check(b, message) {
  if (!b) throw Error(message)
}
const placeholder =
  /\b(?:NONE|UNASSIGNED|TBD|TBA|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNKNOWN|MISSING|UNAVAILABLE|UNNAMED|UNDEFINED|REDACTED|INVALID|NULL|VACANT|UNINCORPORATED|VARIOUS|MULTIPLE|P O BOX|PO BOX|BOX|TEST|UNK|NA|DUMMY|PENDING|TEMP|NOT PROVIDED|NO LOCATION|NOT AVAILABLE|NO NAME|UNDETERMINED|TBC|X{2,})\b/
function address(p) {
  const line = upper(p.GisFile_SitusAddre)
  check(!placeholder.test(line), 'Missing situs')
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  check(
    m && !/^9{5,}$/.test(m[1]) && !/^0+$/.test(m[3]),
    'Incomplete or ambiguous property address',
  )
  const words = m[2].split(' '),
    dir = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const suffix =
    'St Ave Ct Dr Rd Ln Way Trl Pkwy Nck Bnd Path Pl Blvd Sq Ter Cir Pt Hwy Aly Run Loop Walk Cv Trce Hbr Xing Ext Rdg Lndg Grv'
      .split(' ')
      .find((t) => t.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null,
    name = words.join(' ')
  check(
    suffix &&
      /^[A-Z][A-Z '-]*$/.test(name) &&
      !/\b(AND|OR|UNIT|LOT|APT|SUITE|STE|BLDG|BUILDING|SPACE|BOX|CT|LN|RD|ST|DR|NCK)\b/.test(
        name,
      ),
    'Unsupported street',
  )
  const legal = upper(p.GisFile_LegalDescr)
  const unit = /^UNIT ([A-Z0-9-]+) /.exec(legal)?.[1]
  for (const value of [unit, m[3]])
    if (value != null)
      check(
        /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(value) &&
          !placeholder.test(value) &&
          !/^0+$/.test(value),
        'Invalid unit',
      )
  check(!/^UNITS? \S+ (?:AND|&|THRU|TO) /.test(legal), 'Multiple units')
  if (unit && m[3]) check(unit === m[3], 'Unit conflict')
  if (!m[3] && /CONDOMINIUM|CONDO\b/.test(upper(p.GisFile_ClassCode)))
    check(
      unit && !/^0+$/.test(unit) && !/^UNIT \S+ (?:AND|&|THRU|TO) /.test(legal),
      'Ambiguous condominium unit',
    )
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier:
      m[3] ||
      (/CONDOMINIUM|CONDO\b/.test(upper(p.GisFile_ClassCode)) ? unit : null),
    city_name: null,
    state_code: 'SC',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
    county_name: 'Beaufort',
    country_code: 'US',
  }
}
function parcel(d, id) {
  const feature = d.features?.[0],
    p = feature?.attributes,
    rings = feature?.geometry?.rings
  check(
    typeof id === 'string' &&
      pinPattern.test(id) &&
      !d.error &&
      !d.exceededTransferLimit &&
      d.features?.length === 1 &&
      p?.GisFile_PIN === id &&
      p.ParcelPIN === id &&
      p.GisFile_Status === 'A' &&
      d.spatialReference?.wkid === 4326 &&
      d.geometryType === 'esriGeometryPolygon' &&
      rings?.length,
    'Missing, inactive or conflicting parcel',
  )
  for (const ring of rings) {
    check(
      ring.length >= 4 &&
        ring.every(
          ([x, y]) =>
            Number.isFinite(x) &&
            Number.isFinite(y) &&
            x > -81.1 &&
            x < -80.2 &&
            y > 31.9 &&
            y < 32.9,
        ) &&
        JSON.stringify(ring[0]) === JSON.stringify(ring.at(-1)),
      'Invalid Beaufort parcel polygon',
    )
  }
  const site = address(p)
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(clean(p.GisFile_SaleDate))
  const day = m
    ? m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
    : null
  if (day)
    check(
      day > '1900-01-01' &&
        Date.parse(day) <= Date.now() &&
        new Date(day).toISOString().slice(0, 10) === day,
      'Invalid sale date',
    )

  return { site, p, day, rings }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const caps = input.captures.captures,
    r = caps[0]?.request,
    q = r?.multiValueQueryString
  const pin = /^GisFile_PIN='([^']+)'$/.exec(q?.where?.[0])?.[1]
  check(
    pinPattern.test(pin) &&
      caps.length === 1 &&
      caps[0].name === 'parcel' &&
      r.url === endpoint &&
      r.method === 'GET' &&
      input.capture_documents?.parcel &&
      Object.keys(q).length === Object.keys(query(pin)).length &&
      Object.entries(query(pin)).every(
        ([k, v]) => JSON.stringify(q[k]) === JSON.stringify(v),
      ) &&
      [
        input.parcel?.parcel_identifier,
        input.captures.request_identifier,
      ].every((x) => x == null || x === pin),
    'Unexpected parcel request',
  )
  const url =
    endpoint +
    '?' +
    Object.entries(query(pin))
      .map(
        ([k, [v]]) =>
          k +
          '=' +
          encodeURIComponent(v).replace(/'/g, '%27').replace(/%20/g, '+'),
      )
      .join('&')
  check(input.captures.sourceUrl === url, 'Conflicting source URL')
  const { p, site, day, rings } = parcel(
    JSON.parse(await readCapture('parcel')),
    pin,
  )
  let n = 0
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + ++n })
  const src = 'source_http_request'
  await writeJson(src, r)
  await link(
    'source_http_request_has_source_document',
    src,
    input.capture_documents.parcel,
  )
  async function emit(type, key, value) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, src)
  }
  const legal = clean(p.GisFile_LegalDescr),
    cls = upper(p.GisFile_ClassCode)
  const prop = {
    property_type: /\bSINGLEFAMILY\b/.test(cls)
      ? 'SingleFamily'
      : /^(RES|COM)VAC\b/.test(cls)
        ? 'VacantLand'
        : 'LandParcel',
    parcel_identifier: p.GisFile_PIN,
    property_legal_description_text: legal || null,
  }
  if (/^RES(IMP|VAC)\b/.test(cls)) prop.property_usage_type = 'Residential'
  if (/^COM(IMP|VAC)\b/.test(cls)) prop.property_usage_type = 'Commercial'
  if (/\bCONDOMINIUM(LAND)?\b/.test(cls))
    prop.ownership_estate_type = 'Condominium'
  if (/^(RES|COM)VAC\b/.test(cls)) prop.build_status = 'VacantLand'
  if (/^(RES|COM)IMP\b/.test(cls)) prop.build_status = 'Improved'
  const sub = /^LOT [A-Z0-9-]+ (.+?) S\/D\b/.exec(legal)
  if (sub) prop.subdivision = sub[1]

  if (
    p.GisFile_MinYrBuilt === p.GisFile_MaxYrBuilt &&
    Number.isInteger(p.GisFile_MinYrBuilt) &&
    p.GisFile_MinYrBuilt > 1800 &&
    p.GisFile_MinYrBuilt <= new Date().getUTCFullYear() &&
    p.GisFile_Bldgs === 1
  )
    prop.property_structure_built_year = p.GisFile_MinYrBuilt
  await emit('property', 'property', prop)
  await emit('normalized_address', 'site', site)
  await link('property_has_address', 'property', 'site')
  await emit('file', 'file', {
    name: 'Beaufort County GIS parcel ' + pin,
    original_url: url.replace('*', '%2A'),
  })
  await link('property_has_file', 'property', 'file')
  const location = {
    lot: /^LOT ([A-Z0-9-]+) (?!AND |& |TO |THRU )/.exec(legal)?.[1] ?? null,
    block: /\b(?:BLK|BLOCK) ([A-Z0-9-]+)\b/.exec(legal)?.[1] ?? null,
    township: null,
    range: null,
    section: null,
    latitude: null,
    longitude: null,
  }
  await emit('location', 'location', location)
  await link('property_has_location', 'property', 'location')

  if (day) {
    // No parcel allocation field on this layer. Preserve the raw consideration only.
    await emit('sales_history', 'sale', { ownership_transfer_date: day })
    await link('property_has_sales_history', 'property', 'sale')
    const book = clean(p.GisFile_Book),
      page = clean(p.GisFile_Page)
    if (
      /^\d+$/.test(book) &&
      /^\d+$/.test(page) &&
      Number(book) > 0 &&
      Number(page) > 0
    ) {
      await emit('deed', 'deed', { book, page })
      await link('sales_history_has_deed', 'sale', 'deed')
    }
  }
  await emit('parcel', 'parcel', { parcel_identifier: p.GisFile_PIN })
  await link('property_has_parcel', 'property', 'parcel')
  // Horizontal property regimes can share one underlying polygon across units.
  if (
    rings.length === 1 &&
    !site.unit_identifier &&
    !/\bHPR\b|CONDOMINIUM/.test(upper(legal + ' ' + cls))
  ) {
    const polygon = rings[0].map(([longitude, latitude]) => ({
      longitude,
      latitude,
    }))
    await emit('geometry', 'geometry', { polygon })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = Number(p.GisFile_Acres)
  if (Number.isFinite(acres) && acres > 0) {
    await emit('lot', 'lot', {
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type:
        acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null,
      lot_width_feet: null,
      view: null,
      landscaping_features: null,
      fencing_type: null,
      fence_height: null,
      fence_length: null,
      driveway_material: null,
      driveway_condition: null,
      lot_condition_issues: null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  const owner = upper(p.GisFile_Owner1)
  if (
    !clean(p.GisFile_Owner2) &&
    /^[A-Z0-9][A-Z0-9 .'-]*,? (LLC|INC|LP|LLP|LTD|CORP|COMPANY)\.?$/.test(
      owner,
    ) &&
    !/\b(ET AL|AND|TRUSTEE|HEIRS|C\/O)\b/.test(owner)
  ) {
    await emit('company', 'owner', {
      name: owner,
      sunbiz_document_number: null,
    })
    await link('company_has_property', 'owner', 'property')
  }
  if (Number.isInteger(p.GisFile_Bldgs) && p.GisFile_Bldgs > 0) {
    const structure = {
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
    structure.number_of_buildings = p.GisFile_Bldgs
    await emit('structure', 'structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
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
