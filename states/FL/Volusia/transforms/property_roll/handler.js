const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const suffixes =
  /^(?:ST|DR|CT|CIR|LN|AVE|BLVD|PKWY|HWY|RD|PL|WAY|TER|TRL|LOOP|RUN|CV|SQ|PT|PATH|TRCE|PASS|XING|WALK|LNDG|GLN|PLZ|ROW|BND|HOLW|PARK|BLF|PLN|BR|KY|HBR|LKS|CSWY|GRV|LK|RTE|VW|RDG|MDWS|ML|GDNS|COR|HTS|SHRS|TRAK|IS|VLG|GTWY|PNE|VIS|EST|BCH)$/
function address(r) {
  const [no, pre, name, suffix, unit, city, zip, full] = [
    'ADRNO',
    'ADRDIR',
    'ADRSTR',
    'ADRSUF',
    'UNITNO',
    'CITYNAME',
    'ZIP1',
    'ADDRFULL',
  ].map((k) => clean(r[k]).toUpperCase())
  if (
    clean(r.ADRPRE) ||
    !/^[1-9]\d*[A-Z]?$/.test(no) ||
    (pre && !/^(?:N|NE|E|SE|S|SW|W|NW)$/.test(pre)) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    (suffix && !suffixes.test(suffix)) ||
    !/^[A-Z][A-Z .'-]+$/.test(city) ||
    !/^3[2-4]\d{3}(?:-?\d{4})?$/.test(zip) ||
    (clean(r.STATECODE) && clean(r.STATECODE) !== 'FL') ||
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNNAMED|TBD|VACANT|NONE|NULL|NO ADDRESS|NOT ASSIGNED|P\.?O\.? BOX|REDACTED|MULTIPLE|CONFIDENTIAL)\b/.test(
      full + ' ' + city,
    ) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(0+|NA|TBD|NONE|UNKNOWN)$/.test(unit))) ||
    (/^0[45]/.test(r.PC) && !unit)
  )
    return null
  const line = [no, pre, name, suffix].filter(Boolean).join(' ')
  if (
    full !== line &&
    !(unit && [' #', ' # ', ' UNIT ', ' APT ', ' STE ', ' '].some((x) => full === line + x + unit))
  )
    return null
  return {
    street_number: no,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: null,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.length > 5 ? zip.slice(-4) : null,
    state_code: 'FL',
    county_name: 'Volusia',
    country_code: 'US',
    unit_identifier: unit || null,
    route_number: null,
  }
}
function parcel(r) {
  const use = clean(r.PC).slice(0, 2)
  const count = Number(r.BLDGCOUNT)
  const property = {
    parcel_identifier: r.ALT_ID,
    // VCPA splits a continuous legal description at fixed-width boundaries, including mid-word.
    property_legal_description_text: clean([r.LEGAL1, r.LEGAL2, r.LEGAL3].join('')) || null,
    property_type: ['04', '05'].includes(use)
      ? 'Unit'
      : use === '02' && count === 1
        ? 'ManufacturedHome'
        : count > 0
          ? 'Building'
          : 'LandParcel',
  }
  if (['01', '02', '03', '04', '05', '08'].includes(use))
    property.property_usage_type = 'Residential'
  if (/^[1-3]\d$/.test(use)) property.property_usage_type = 'Commercial'
  if (/^4\d$/.test(use)) property.property_usage_type = 'Industrial'
  if (count > 0) property.build_status = 'Improved'
  if (/^[1-9]\d*$/.test(clean(r.LIVUNIT))) property.number_of_units = Number(r.LIVUNIT)
  if (use === '08' && count === 1 && property.number_of_units > 1)
    property.structure_form =
      { 2: 'Duplex', 3: 'Triplex', 4: 'Quadplex' }[property.number_of_units] ?? 'MultiFamily5Plus'
  if (clean(r.SUBDIV)) property.subdivision = clean(r.SUBDIV)
  return property
}
const layer =
  'https://maps5.vcgov.org/arcgis/rest/services/Open_Data/Open_Data_3/FeatureServer/34/query'
export async function handler({
  input,
  map,
  readCapture,
  writeJson,
  writeRelationship,
  skip,
  block,
  reject,
}) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  const q = request?.multiValueQueryString
  if (
    captures.length !== 1 ||
    captures[0].name !== 'ownership' ||
    request?.method !== 'GET' ||
    request.url !== layer ||
    Object.keys(q || {}).length !== 7 ||
    captures[0].provenance?.source_id !== 'ownership_pages' ||
    captures[0].provenance.kind !== 'extract' ||
    !Array.isArray(q.where) ||
    q.where.length !== 1 ||
    Object.entries({
      orderByFields: 'OBJECTID ASC',
      resultRecordCount: '1000',
      outFields: '*',
      returnGeometry: 'true',
      outSR: '4326',
      f: 'json',
    }).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v)
  )
    return reject('UNEXPECTED_GIS_REQUEST')
  const cursor = /^(?:1=1|OBJECTID > (\d+))$/.exec(q.where[0])
  const subset = /^ALT_ID IN \('\d{4}[A-Z0-9]{8}'(?:,'\d{4}[A-Z0-9]{8}'){0,24}\)$/.test(q.where[0])
  if (!cursor && !subset) return reject('INVALID_OWNERSHIP_PAGE')
  const selected = input.captures.request_identifier
  const data = JSON.parse(await readCapture('ownership'))
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    return block('INCOMPLETE_GIS_RESPONSE')
  if (!data.features.length) return skip('NO_GIS_MATCH')
  if (data.features.length !== 1) return reject('AMBIGUOUS_GIS_MATCH')
  const feature = data.features[0]
  const r = feature.attributes
  if (
    !r ||
    r.ALT_ID !== selected ||
    !Number.isSafeInteger(r.OBJECTID) ||
    r.OBJECTID <= Number(cursor?.[1] || -1) ||
    (subset && !q.where[0].includes("'" + selected + "'")) ||
    (r.PID && r.PID !== r.ALT_ID) ||
    String(r.ALTKEY) !== r.PARID
  )
    return reject('MISMATCHED_GIS_PARCEL')
  // LASTSALEDT is an ArcGIS timestamp for the local sale day. The layer gives
  // no recording or allocation flag to support assigning a total price.
  let sale = null
  if (r.LASTSALEDT != null) {
    const when = new Date(r.LASTSALEDT)
    if (
      !Number.isSafeInteger(r.LASTSALEDT) ||
      !Number.isFinite(when.getTime()) ||
      when.getUTCFullYear() < 1800 ||
      when.getUTCFullYear() > 2100
    )
      return reject('INVALID_SALE_DATE')
    sale = { ownership_transfer_date: when.toISOString().slice(0, 10) }
  }
  const capture = 'ownership'
  const report = 'Volusia County Parcel Ownership ' + r.ALT_ID
  const original_url =
    layer +
    '?where=' +
    encodeURIComponent(q.where[0])
      .replaceAll("'", '%27')
      .replaceAll('(', '%28')
      .replaceAll(')', '%29') +
    '&outFields=%2A&orderByFields=OBJECTID%20ASC&resultRecordCount=1000&returnGeometry=true&outSR=4326&f=json'

  // Lexicon supports one exterior ring. Never collapse parts or erase holes.
  const rings = feature.geometry?.rings
  let polygon
  if (rings?.length === 1) {
    const ring = rings[0]
    if (
      data.spatialReference?.wkid !== 4326 ||
      ring.length < 4 ||
      !ring.every(
        ([x, y]) =>
          Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 180 && Math.abs(y) <= 90,
      ) ||
      ring[0][0] !== ring[ring.length - 1][0] ||
      ring[0][1] !== ring[ring.length - 1][1]
    )
      return reject('INVALID_PARCEL_GEOMETRY')
    polygon = ring.map(([longitude, latitude]) => ({ longitude, latitude }))
  }
  if (
    typeof r.ALT_ID !== 'string' ||
    !/^\d{4}[A-Z0-9]{8}$/.test(r.ALT_ID) ||
    /^0+$/.test(r.ALT_ID) ||
    !/^\d{7}$/.test(r.PARID)
  )
    return reject('INVALID_PARCEL_IDENTIFIERS')
  const supplied = input.captures.request_identifier
  if (
    supplied != null &&
    (typeof supplied !== 'string' || supplied.trim().toUpperCase().replace(/-/g, '') !== selected)
  )
    return reject('PARCEL_SELECTOR_MISMATCH')
  if (!/^\d+$/.test(clean(r.BLDGCOUNT))) return reject('MISSING_BUILDING_COUNT')
  const site = address(r)
  if (!site) return skip('NO_UNAMBIGUOUS_SITUS')
  const property = parcel(r)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  await writeJson('source_http_request', request)
  if (input.capture_documents)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents[capture],
    )
  async function emit(type, record, key = type) {
    await writeJson(key, record)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('file', { name: report, original_url })
  await link('property_has_file', 'property', 'file')
  const location = {
    township: r.TOWNSHIP || null,
    range: r.RANGE || null,
    section: r.SECTION_PLSS || r.SECTION || null,
    block: r.BLOCK || null,
    lot: r.LOT || null,
  }
  if (Object.values(location).some(Boolean)) {
    await emit('location', location)
    await link('property_has_location', 'property', 'location')
  }
  // JSON leaf mappings preserve provenance even when one field uses several
  // columns, e.g. the fixed-width legal description or a split street line.
  const trace = (entity, targets) => {
    for (const [field, keys] of Object.entries(targets)) {
      for (const key of keys.split(' ')) {
        if (clean(r[key])) map(capture, ['features', 0, 'attributes', key], { entity, field })
      }
    }
  }
  trace('property', {
    parcel_identifier: 'ALT_ID',
    property_legal_description_text: 'LEGAL1 LEGAL2 LEGAL3',
    property_type: 'PC BLDGCOUNT',
    ...(property.property_usage_type && { property_usage_type: 'PC' }),
    ...(property.build_status && { build_status: 'BLDGCOUNT' }),
    ...(property.number_of_units && { number_of_units: 'LIVUNIT' }),
    ...(property.structure_form && { structure_form: 'LIVUNIT PC BLDGCOUNT' }),
    ...(property.subdivision && { subdivision: 'SUBDIV' }),
  })
  trace('normalized_address', {
    street_number: 'ADRNO',
    street_pre_directional_text: 'ADRDIR',
    street_name: 'ADRSTR',
    street_suffix_type: 'ADRSUF',
    unit_identifier: 'UNITNO',
    city_name: 'CITYNAME',
    postal_code: 'ZIP1',
    ...(site.plus_four_postal_code && { plus_four_postal_code: 'ZIP1' }),
  })
  if (Object.values(location).some(Boolean))
    trace('location', {
      township: 'TOWNSHIP',
      range: 'RANGE',
      section: 'SECTION_PLSS',
      block: 'BLOCK',
      lot: 'LOT',
    })
  if (sale) trace('sales_history', { ownership_transfer_date: 'LASTSALEDT' })
  trace('parcel', { parcel_identifier: 'ALT_ID' })
  await emit('parcel', { parcel_identifier: r.ALT_ID })
  await link('property_has_parcel', 'property', 'parcel')
  if (polygon) {
    map(capture, ['features', 0, 'geometry', 'rings', 0], { entity: 'geometry', field: 'polygon' })
    await emit('geometry', { polygon })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  if (sale) {
    await emit('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
  }
  if (r.LANDACRES > 0 || (Number.isInteger(r.LANDSQFT) && r.LANDSQFT > 0)) {
    const lot = emptyLot()
    if (r.LANDACRES > 0) lot.lot_size_acre = r.LANDACRES
    if (Number.isInteger(r.LANDSQFT) && r.LANDSQFT > 0) lot.lot_area_sqft = r.LANDSQFT
    trace('lot', {
      ...(lot.lot_size_acre && { lot_size_acre: 'LANDACRES' }),
      ...(lot.lot_area_sqft && { lot_area_sqft: 'LANDSQFT' }),
    })
    await emit('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  if (r.BLDGCOUNT > 0) {
    const structure = emptyStructure()
    structure.number_of_buildings = r.BLDGCOUNT
    const stories = Math.max(r.RES_MAX_STORIES || 0, r.COM_MAX_STORIES || 0)
    if (r.BLDGCOUNT === 1 && stories > 0) structure.number_of_stories = stories
    trace('structure', {
      number_of_buildings: 'BLDGCOUNT',
      ...(structure.number_of_stories && { number_of_stories: 'RES_MAX_STORIES COM_MAX_STORIES' }),
    })
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  // SFLA is the aggregate living area. Room counts cannot establish
  // per-room finish or fixture types. Commercial gross area is not SFLA.
  if (Number.isInteger(r.RES_TOTAL_SFLA) && r.RES_TOTAL_SFLA > 0) {
    trace('layout', { size_square_feet: 'RES_TOTAL_SFLA', livable_area_sq_ft: 'RES_TOTAL_SFLA' })
    await emit('layout', {
      ...emptyLayout(),
      space_type: 'Living Area',
      space_type_index: '1',
      is_finished: true,
      is_exterior: false,
      size_square_feet: r.RES_TOTAL_SFLA,
      livable_area_sq_ft: r.RES_TOTAL_SFLA,
    })
    await link('property_has_layout', 'property', 'layout')
  }
  // Treat only a single unequivocal owner as eligible for the mailing link.
  const name = clean(r.OWNER1)
  const owner = !clean(r.OWNER2) && !clean(r.CAREOF) && ownerRecord(name)
  if (owner) {
    trace(
      owner.type,
      owner.type === 'company'
        ? { name: 'OWNER1' }
        : {
            first_name: 'OWNER1',
            last_name: 'OWNER1',
            ...(owner.value.middle_name && { middle_name: 'OWNER1' }),
            ...(owner.value.suffix_name && { suffix_name: 'OWNER1' }),
          },
    )
    await emit(owner.type, owner.value)
    await link(owner.type + '_has_property', owner.type, 'property')
    const mail = mailing(r)
    if (mail) {
      trace('normalized_address_2', {
        street_number: 'MAILADDR1',
        street_name: 'MAILADDR1',
        street_suffix_type: 'MAILADDR1',
        ...(mail.street_pre_directional_text && { street_pre_directional_text: 'MAILADDR1' }),
        ...(mail.unit_identifier && { unit_identifier: 'MAILADDR1' }),
        city_name: 'MAILCITY',
        state_code: 'MAILSTATE',
        postal_code: 'MAILZIP',
        ...(mail.plus_four_postal_code && { plus_four_postal_code: 'MAILZIP' }),
      })
      await emit('normalized_address', mail, 'normalized_address_2')
      await link(owner.type + '_has_mailing_address', owner.type, 'normalized_address_2')
    }
  }
}
function ownerRecord(name) {
  if (
    !name ||
    /\b(?:REDACTED|UNKNOWN|EXEMPT|CONFIDENTIAL|WITHHELD|PROTECTED|TRUST|TRUSTEE|ESTATE|ET AL)\b/.test(
      name,
    )
  )
    return null
  if (/\b(?:LLC|INC|CORP|LTD|CORPORATION|LLP)\.?$/.test(name))
    return { type: 'company', value: { name, sunbiz_document_number: null } }
  if (
    /\b(?:ASSOCIATES|GROUP|HOLDINGS|STATE|LAND|CITY|BANK|CHURCH|UNIVERSITY|SCHOOL|COUNTY|COMPANY|INVESTMENTS|TR|LIFE|HEIRS|CUSTODIAN|FAMILY|PARTNERS|HOMES|PROPERTIES|ENTERPRISES|DEVELOPMENT|REALTY|ASSOCIATION)\b/.test(
      name,
    )
  )
    return null
  const parts = name.match(/^([A-Z]{2,}) ([A-Z]{2,})(?: ([A-Z]+))?(?: (JR|SR|II|III|IV))?$/)
  if (!parts || /^(JR|SR|II|III|IV)$/.test(parts[3])) return null
  const title = (v) => (v ? v[0] + v.slice(1).toLowerCase() : null)
  return {
    type: 'person',
    value: {
      first_name: title(parts[2]),
      last_name: title(parts[1]),
      middle_name: title(parts[3]),
      suffix_name: { JR: 'Jr.', SR: 'Sr.' }[parts[4]] || parts[4] || null,
      prefix_name: null,
      birth_date: null,
      veteran_status: null,
      us_citizenship_status: null,
    },
  }
}
function mailing(r) {
  if (
    clean(r.MAILADDR2) ||
    clean(r.MAILADDR3) ||
    !['', 'US', 'USA', 'UNITED STATES'].includes(clean(r.MAILCOUNTRY))
  )
    return null
  const parts = clean(r.MAILADDR1).match(
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NW|NE|SW|SE) )?([A-Z0-9 .'-]+?) ([A-Z]+)(?: (?:# ?|(?:APT|UNIT|STE|SUITE) )([A-Z0-9-]+))?$/,
  )
  const zip = clean(r.MAILZIP).match(/^(\d{5})(?:-?(\d{4}))?$/)
  const city = clean(r.MAILCITY),
    state = clean(r.MAILSTATE)
  if (
    !parts ||
    !suffixes.test(parts[4]) ||
    !zip ||
    zip[1] === '00000' ||
    !/^([A-Z][A-Z .'-]+)$/.test(city) ||
    !/^([A-Z]{2})$/.test(state)
  )
    return null
  return {
    street_number: parts[1],
    street_pre_directional_text: parts[2] || null,
    street_name: parts[3],
    street_suffix_type: parts[4][0] + parts[4].slice(1).toLowerCase(),
    street_post_directional_text: null,
    unit_identifier: parts[5] || null,
    route_number: null,
    city_name: city,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    state_code: state,
    country_code: 'US',
  }
}
function emptyStructure() {
  return {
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
}

function emptyLayout() {
  return {
    flooring_material_type: null,
    size_square_feet: null,
    has_windows: null,
    window_design_type: null,
    window_material_type: null,
    window_treatment_type: null,
    furnished: null,
    paint_condition: null,
    flooring_wear: null,
    clutter_level: null,
    visible_damage: null,
    countertop_material: null,
    cabinet_style: null,
    fixture_finish_quality: null,
    design_style: null,
    natural_light_quality: null,
    decor_elements: null,
    pool_type: null,
    pool_equipment: null,
    spa_type: null,
    safety_features: null,
    view_type: null,
    lighting_features: null,
    condition_issues: null,
    pool_condition: null,
    pool_surface_type: null,
    pool_water_quality: null,
  }
}

function emptyLot() {
  return {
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
}
