const layer = 'https://gis.montgomerytn.gov/gisserver/rest/services/Parcels/MapServer/0/query'
// ParcelNo is the printed map/group/parcel/special-interest number. The numeric
// internal ParcelId changes when the Assessor rolls to another assessment year.
const parcelPattern = /^(\d{3}[A-Z]?) (?:([A-Z]) )?(\d{5}) [A-Z]?\d{3}$/
const linkPattern = /^063\d{3}[A-Z ] [A-Z ] \d{5}$/
function filter(id) {
  if (parcelPattern.test(id)) return "ParcelNo='" + id + "'"
  if (linkPattern.test(id)) return "GISLINK='" + id + "'"
  throw Error('Invalid Montgomery parcel identifier')
}
function cards(data, id) {
  const parts = parcelPattern.exec(data.features?.[0]?.attributes?.ParcelNo)
  if (
    !parts ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    !data.features.length
  )
    throw invalidSourceRecord;
  const rows = data.features.map((f) => f.attributes)
  const p = rows[0]
  const gis = '063' + parts[1].padEnd(4) + ' ' + (parts[2] || ' ') + ' ' + parts[3]
  if (
    !Number.isInteger(p.TotalCards) ||
    rows.length !== p.TotalCards ||
    !Number.isSafeInteger(p.ParcelId) ||
    p.ParcelId <= 0
  )
    throw invalidSourceRecord;
  const building = new Set(
    'BldgId BldgNo BldgCardNo BldgType BldgTypeDesc YearBuilt EffYearBuilt Decade AssmtClass BldgMktValue BldgFinalValue BldgImgId ImgPath BldgSketchId SketchPath BaseArea TotalAdjArea LivingArea UnfinishedArea GarageArea NoStories NoUnits NoRooms NoBeds NoBaths NoFireplaces ExtraFixtures BathTile CabMillWork Electrical ExteriorWall FloorFinish FloorSystem Foundation GradeFactor HeatAir InteriorFinish PaintDecor PartitionFactor RoofCoverDeck RoofFraming SizeFactor StructuralFrame OBJECTID SpatialID WebUrl'.split(
      ' ',
    ),
  )
  const seen = new Set(),
    numbers = new Set(),
    ids = new Set()
  for (const r of rows) {
    if (
      (linkPattern.test(id) ? r.GISLINK : r.ParcelNo) !== id ||
      r.COUNTY_ID !== 63 ||
      r.RetiredByRecord ||
      [r.GISLINK, r.CAMA_GISLink, r.ParcelPointGISLINK].some((x) => x !== gis) ||
      !r.WebUrl?.includes('?id=' + r.ParcelId + '&card=' + r.BldgCardNo + '&') ||
      seen.has(r.BldgCardNo) ||
      !Number.isInteger(r.BldgCardNo) ||
      r.BldgCardNo > rows.length ||
      r.BldgCardNo < 0 ||
      (r.BldgCardNo === 0 ? rows.length !== 1 || r.BldgId !== 0 : !(r.BldgId > 0))
    )
      throw invalidSourceRecord;
    if (numbers.has(r.BldgNo) || ids.has(r.BldgId)) throw Error('Repeated building')
    numbers.add(r.BldgNo)
    ids.add(r.BldgId)
    seen.add(r.BldgCardNo)
    // A parcel has one polygon, assessment, situs and last transfer. Only
    // building columns, the card URL and the joined row key may vary.
    if (Object.keys({ ...p, ...r }).some((k) => !building.has(k) && p[k] !== r[k]))
      throw Error('Conflicting parcel cards')
  }
  return rows.sort((a, b) => a.BldgCardNo - b.BldgCardNo)
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const suffix = {
  RD: 'Rd',
  DR: 'Dr',
  LN: 'Ln',
  CT: 'Ct',
  CIR: 'Cir',
  ST: 'St',
  AVE: 'Ave',
  AV: 'Ave',
  BLVD: 'Blvd',
  PL: 'Pl',
  WAY: 'Way',
  CV: 'Cv',
  TRL: 'Trl',
  TER: 'Ter',
  PKWY: 'Pkwy',
  PIKE: 'Pike',
  HWY: 'Hwy',
  LOOP: 'Loop',
  PT: 'Pt',
  XING: 'Xing',
  WALK: 'Walk',
  SQ: 'Sq',
  PASS: 'Pass',
  PATH: 'Path',
  RUN: 'Run',
  BND: 'Bnd',
  HL: 'Hl',
  TRCE: 'Trce',
  RDG: 'Rdg',
  VW: 'Vw',
  ALY: 'Aly',
  EXPY: 'Expy',
  ROAD: 'Rd',
  STREET: 'St',
  DRIVE: 'Dr',
  LANE: 'Ln',
  COURT: 'Ct',
  AVENUE: 'Ave',
  CIRCLE: 'Cir',
  BOULEVARD: 'Blvd',
}
function address(line, city, state = 'TN', zip = '', unit = '') {
  const placeholder =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNDETERMINED|UNDEFINED|UNINCORPORATED|NOT AVAILABLE|PENDING|UNAVAILABLE|UNNAMED|UNADDRESSED|TBD|TBA|NO ADDRESS|NOT ASSIGNED|NONE|NULL|INVALID|VACANT|TEST|NA|N\/A)\b/
  if (
    typeof line !== 'string' ||
    typeof city !== 'string' ||
    [line, city, unit].some((x) => placeholder.test(clean(x)))
  )
    throw invalidSourceRecord;
  let street = clean(line).replace(/\./g, '')
  const part = street.match(
    /^(\d+[A-Z]?) (?:#([A-Z0-9]+) )?(.+?)(?: (?:#|UNIT |APT |SUITE |STE )([A-Z0-9]+))?$/,
  )
  if (
    !part ||
    !/[1-9]/.test(part[1]) ||
    !/^[A-Z][A-Z '-]+$/.test(clean(city)) ||
    !/^[A-Z]{2}$/.test(state)
  )
    throw Error('Missing street number or city')
  if (part[2] && part[4]) throw Error('Multiple unit designators')
  const units = [part[2], part[4], clean(unit)].filter(Boolean)
  if (new Set(units).size > 1 || units.some((x) => !/^(?!0+$)[A-Z0-9]+$/.test(x)))
    throw Error('Conflicting unit')
  const words = part[3].split(' ')
  const dir = /^(?:N|E|W|S|NE|NW|SE|SW)$/
  const post = words.length > 2 && dir.test(words.at(-1)) ? words.pop() : null
  const type = suffix[words.pop()]
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null
  const name = words.join(' ')
  if (
    !type ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|LOT|UNIT|STE|SUITE|BLDG|AND|OR|BOX|\d+)\b/.test(name) ||
    words.some((s, i) => i > 0 && i < words.length - 1 && suffix[s])
  )
    throw invalidSourceRecord;
  const postal = /^(?!00000|99999)(\d{5})(?:-?(\d{4}))?$/.exec(clean(zip))
  if (zip && !postal) throw Error('Invalid ZIP')
  return {
    street_number: part[1],
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: units[0] || null,
    city_name: clean(city),
    state_code: state,
    country_code: 'US',
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
    route_number: null,
  }
}
function money(s) {
  if (typeof s !== 'string' || !/^\$(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(s))
    throw Error('Invalid assessor currency')
  return Number(s.slice(1).replace(/,/g, ''))
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [capture] = input.captures.captures
  const request = capture?.request,
    q = request?.multiValueQueryString
  const id = /^(?:ParcelNo|GISLINK)='([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (
    input.captures.captures.length !== 1 ||
    capture?.name !== 'parcel' ||
    request?.url !== layer ||
    request.method !== 'GET' ||
    !id ||
    filter(id) !== q.where[0] ||
    Object.keys(q).sort().join() !== 'f,outFields,outSR,returnGeometry,where' ||
    q.f?.join() !== 'json' ||
    q.where.length !== 1 ||
    q.outFields?.join() !== '*' ||
    q.outSR?.join() !== '4326' ||
    q.returnGeometry?.join() !== 'true' ||
    !input.capture_documents?.parcel
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const rows = cards(data, id),
    p = rows[0]
  const site = { ...address(p.PropertyAddress, p.PropertyCity), county_name: 'Montgomery' }
  const unit = /^U-?([A-Z0-9]+)$/.exec(clean(p.Lot1))
  if (
    unit &&
    (unit[1] !== site.unit_identifier || (clean(p.Lot_Number) && clean(p.Lot_Number) !== unit[1]))
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  await emit('normalized_address', site)
  const use = clean(p.LandUseDesc)
  const residential = /\bRESIDENTIAL\b/.test(use)
  const property = {
    parcel_identifier: id,
    property_legal_description_text: null,
    property_type:
      p.VacantLand === 'Y'
        ? 'VacantLand'
        : site.unit_identifier
          ? 'Unit'
          : /^SINGLE FAMILY\b/.test(p.BldgTypeDesc) && rows.length === 1
            ? 'SingleFamily'
            : 'LandParcel',
  }
  if (residential) property.property_usage_type = 'Residential'
  else if (use.includes('COMMERCIAL')) property.property_usage_type = 'Commercial'
  else if (use.includes('INDUSTRIAL')) property.property_usage_type = 'Industrial'
  else if (use.includes('AGRICULTURAL')) property.property_usage_type = 'Agricultural'
  if (p.Subdivision && !/^(N\/A|NONE|UNKNOWN)$/.test(clean(p.Subdivision)))
    property.subdivision = clean(p.Subdivision)
  if (clean(p.Zoning)) property.zoning = [p.Zoning, p.Zoning2].map(clean).filter(Boolean).join(', ')
  if (rows.length === 1 && p.BldgId > 0) {
    if (/^TOWN HSE/.test(p.BldgTypeDesc)) property.structure_form = 'TownhouseRowhouse'
    if (p.YearBuilt > 0) property.property_structure_built_year = p.YearBuilt
    if (p.EffYearBuilt > 0) property.property_effective_built_year = p.EffYearBuilt
    if (p.NoUnits > 0) property.number_of_units = p.NoUnits
    if (residential && p.LivingArea > 0) property.livable_floor_area = String(p.LivingArea)
  }
  await emit('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  const location = {
    section: null,
    township: null,
    range: null,
    block: clean(p.Block1) || null,
    lot: clean(p.Lot1) || clean(p.Lot_Number) || null,
  }
  if (p.XCoordinate && p.YCoordinate) {
    const latitude = Number(p.YCoordinate),
      longitude = Number(p.XCoordinate)
    if (!(latitude > 36 && latitude < 37 && longitude < -86 && longitude > -89))
      throw invalidSourceRecord;
    Object.assign(location, { latitude, longitude })
  }
  await emit('location', location)
  await link('property_has_location', 'property', 'location')
  const query = Object.entries(q)
    .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27').replace(/\*/g, '%2A'))
    .join('&')
  await emit('file', {
    name: 'Montgomery assessor parcel ' + p.ParcelNo,
    original_url: layer + '?' + query,
  })
  await link('property_has_file', 'property', 'file')
  // RecordYear belongs to this appraisal roll. It can precede billing, and
  // neither an annual bill nor monthly payments are present in the GIS record.
  const total = money(p.TotalImprovementValue),
    land = money(p.MktLandValue),
    market = money(p.MktAppraisedValue),
    assessed = money(p.AssessedValue)
  if (
    !Number.isInteger(p.RecordYear) ||
    p.RecordYear < 1900 ||
    p.RecordYear > 2100 ||
    !market ||
    land + total !== market ||
    money(p.BuildingValue) + money(p.MiscImprovementValue) !== total ||
    assessed > money(p.AppraisedValue)
  )
    throw Error('Missing year or inconsistent appraisal')
  const assessment = {
    tax_year: p.RecordYear,
    property_building_amount: total,
    property_land_amount: land,
    property_market_value_amount: market,
    property_assessed_value_amount: assessed,
    period_start_date: null,
    period_end_date: null,
    monthly_tax_amount: null,
  }
  if (money(p.AgUseValue) > 0) assessment.agricultural_valuation_amount = money(p.AgUseValue)
  await emit('tax', assessment)
  await link('property_has_tax', 'property', 'tax')
  // SaleType describes the physical condition at transfer, not the legal
  // instrument type. SalesPrice is parcel-level, DeedSalesPrice is deed-level.
  const validTransfer =
    Number.isSafeInteger(p.SalesDate) && p.SalesDate > 0 && p.SalesDate <= p.UpdateDate
  if (validTransfer) {
    const date = new Date(p.SalesDate).toISOString().slice(0, 10)
    const amount = clean(p.SalesPrice) ? money(p.SalesPrice) : null
    if (
      amount > 0 &&
      clean(p.DeedSalesPrice) &&
      money(p.DeedSalesPrice) > 0 &&
      amount > money(p.DeedSalesPrice)
    )
      throw invalidSourceRecord;
    const sale = { ownership_transfer_date: date }
    if (
      amount > 0 &&
      !/MULTI[- ]?PARCEL|MULTIPLE|GROUP SALE/.test(clean(p.SaleType + ' ' + p.ReasonCode))
    )
      sale.purchase_price_amount = amount
    await emit('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
  }
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (clean(p.TaxingDistrict)) {
    await emit('tax_jurisdiction', { jurisdiction_name: clean(p.TaxingDistrict) })
    await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction')
  }
  const acres = p.DeedAcreage > 0 ? p.DeedAcreage : p.CalculatedArea || p.CalcAcreage
  if (acres > 0) {
    await emit('lot', {
      ...{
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
      },
      lot_type: acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_area_sqft: Math.round(acres * 43560),
      lot_size_acre: acres,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  const rings = data.features[0].geometry?.rings
  if (data.spatialReference?.wkid === 4326 && rings?.length === 1) {
    const polygon = rings[0].map(([longitude, latitude]) => ({ longitude, latitude }))
    if (
      polygon.length < 4 ||
      JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1)) ||
      data.features.some((f) => JSON.stringify(f.geometry?.rings) !== JSON.stringify(rings))
    )
      throw invalidSourceRecord;
    await emit('geometry', { polygon })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  if (validTransfer) {
    const instrument = clean(p.InstrumentNumber)
    if (instrument && !/^(?:0+|NONE|N\/A|UNKNOWN)$/.test(instrument)) {
      const deed = { instrument_number: instrument }
      const ref = /^V(\d+)-(\d+)$/.exec(instrument)
      if (ref) {
        deed.volume = ref[1]
        deed.page = ref[2]
      }
      if (p.InstrumentType === 'QTC') deed.deed_type = 'Quitclaim Deed'
      // DeedBook and DeedPage occur in the subdivision fields and are not
      // verified as references to this transfer.
      await emit('deed', deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  const owners = [p.Owner1, p.Owner2].map(clean).filter(Boolean)
  const grantee = clean(p.Grantee)
  const joint = /^([A-Z'-]+) ([A-Z'-]+) ETUX ([A-Z'-]+)$/.exec(grantee)
  const buyers =
    joint && owners.includes(joint[1] + ' ' + joint[2]) && owners.includes(joint[1] + ' ' + joint[3])
      ? owners
      : String(p.Grantee || '')
          .split(/;|\s{2,}/)
          .map(clean)
          .filter(Boolean)
  let mail
  try {
    if (p.MailZip && p.MailState)
      mail = address(p.MailingAddress, p.MailCity, clean(p.MailState), p.MailZip)
  } catch {
    /* Unstructured mailing lines are retained in the capture only. */
  }
  let mailKey
  const title = (x) => x.toLowerCase().replace(/(^|[-' ])[a-z]/g, (x) => x.toUpperCase())
  let idx = 0
  for (const party of new Set([...owners, ...(validTransfer ? buyers : [])])) {
    const company =
      /\b(?:LLC|L\.L\.C\.|INC\.?|LP|LTD\.?|LLP|PARTNERSHIP|CORP\.?|CORPORATION|COMPANY|BANK)$/.test(
        party,
      )
    const type = company ? 'company' : 'person'
    let entity
    if (company) entity = { name: party, sunbiz_document_number: null }
    else {
      if (
        /\b(ET|ETUX|ETAL|UX|TR|TRUST|ESTATE|TRUSTEE|CITY|COUNTY|HEIRS|UNKNOWN|NONE|REDACTED|UNLISTED|ASSOCIATION|LLC|CHURCH|BANK|PROPERTIES|INVESTMENTS|HOMES|COMPANY|OF|DEPT|SCHOOL|AUTHORITY)\b/.test(
          party,
        )
      )
        continue
      const m = /^([A-Z'-]{2,}) ([A-Z'-]{2,})(?: ([A-Z'-]+?))?(?: (JR|SR|II|III|IV))?$/.exec(party)
      if (!m) continue
      const suffix = { SR: 'Sr.', JR: 'Jr.' }[m[4]] || m[4] || null
      entity = {
        last_name: title(m[1]),
        first_name: title(m[2]),
        middle_name: m[3] ? title(m[3]) : null,
        suffix_name: suffix,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      }
    }
    const key = await emit(type, entity, type + '_' + idx++)
    if (validTransfer && buyers.includes(party))
      await link('sales_history_has_' + type, 'sales_history', key)
    if (owners.includes(party)) {
      await link(type + '_has_property', key, 'property')
      if (mail) {
        if (!mailKey) mailKey = await emit('normalized_address', mail, 'normalized_address_mail')
        await link(type + '_has_mailing_address', key, mailKey)
      }
    }
  }
  // A building card is a distinct improvement, even when multiple cards
  // have identical construction and floor areas.
  const layoutDefaults = {
    space_type: null,
    space_type_index: null,
    flooring_material_type: null,
    size_square_feet: null,
    has_windows: null,
    window_design_type: null,
    window_material_type: null,
    window_treatment_type: null,
    is_finished: null,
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
    is_exterior: null,
    pool_condition: null,
    pool_surface_type: null,
    pool_water_quality: null,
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
  if (rows.length > 1) {
    await emit(
      'structure',
      { ...structureDefaults, number_of_buildings: rows.length },
      'structure_total',
    )
    await link('property_has_structure', 'property', 'structure_total')
  }
  const structures = new Map()
  for (const b of rows) {
    if (!b.BldgId) continue
    const n = Number(b.BldgNo)
    if (!Number.isInteger(n) || n < 1) throw Error('Invalid building number')
    for (const [label, url] of [
      ['image', b.ImgPath],
      ['sketch', b.SketchPath],
    ]) {
      // These are published links only. No image or sketch request is made.
      if (
        !url ||
        !/^https:\/\/gis\.mcgtn\.org\/captureweb\/(RRImages|Sketches)\/[A-Za-z0-9_.\/-]+$/.test(url)
      )
        continue
      const key = await emit(
        'file',
        {
          name: label + ' for building ' + b.BldgNo,
          original_url: url,
          ...(label === 'image' ? { document_type: 'PropertyImage' } : {}),
        },
        'file_' + label + '_' + n,
      )
      await link('property_has_file', 'property', key)
    }
    const obj = {
      ...layoutDefaults,
      is_exterior: false,
      is_finished: b.InteriorFinish !== 'UNFINISHED' && b.LivingArea > 0,
      space_type: 'Building',
      space_type_index: String(b.BldgCardNo),
      building_number: n,
    }
    if (b.YearBuilt > 0) obj.built_year = b.YearBuilt
    if (residential && b.LivingArea > 0) obj.livable_area_sq_ft = b.LivingArea
    // BaseArea is a footprint, not the whole multi-story building.
    const layout = await emit('layout', obj, 'layout_' + n)
    await link('property_has_layout', 'property', layout)
    const structure = { ...structureDefaults }
    if (rows.length === 1) structure.number_of_buildings = 1
    if (b.NoStories > 0) structure.number_of_stories = b.NoStories
    if (b.InteriorFinish === 'UNFINISHED' && b.BaseArea > 0 && b.BaseArea === b.LivingArea)
      structure.unfinished_base_area = b.BaseArea
    if (b.FloorSystem === 'SLAB ON GRADE') {
      structure.foundation_type = 'Slab on Grade'
      structure.subfloor_material = 'Concrete Slab'
    }
    if (/RANCH/.test(b.BldgTypeDesc)) structure.architectural_style_type = 'Ranch'
    if (b.ExteriorWall === 'COMMON BRICK' || b.ExteriorWall === 'BRICK')
      structure.exterior_wall_material_primary = 'Brick'
    if (/PREFINISHED METAL/.test(b.ExteriorWall))
      structure.exterior_wall_material_primary = 'Metal Siding'
    if (b.InteriorFinish === 'DRYWALL') structure.interior_wall_surface_material_primary = 'Drywall'
    if (b.FloorFinish === 'CARPET') structure.flooring_material_primary = 'Carpet'
    if (/COMPOSITION SHINGLE/.test(b.RoofCoverDeck)) structure.roof_material_type = 'Composition'
    if (/METAL/.test(b.RoofCoverDeck)) structure.roof_material_type = 'Metal'
    structure.roof_design_type =
      { GABLE: 'Gable', HIP: 'Hip', FLAT: 'Flat', 'GABLE/HIP': 'Combination' }[b.RoofFraming] || null
    if (Object.values(structure).some(Boolean)) {
      const sig = JSON.stringify(structure)
      if (!structures.has(sig)) structures.set(sig, await emit('structure', structure, 'structure_' + n))
      await link('layout_has_structure', layout, structures.get(sig))
      if (rows.length === 1) await link('property_has_structure', 'property', structures.get(sig))
    }
    if (/\bSPLIT\b|HEAT & COOLING PKG/.test(b.HeatAir)) {
      const u = await emit(
        'utility',
        {
          ...{
            cooling_system_type: null,
            heating_system_type: null,
            public_utility_type: null,
            sewer_type: null,
            water_source_type: null,
            plumbing_system_type: null,
            plumbing_system_type_other_description: null,
            electrical_panel_capacity: null,
            electrical_wiring_type: null,
            hvac_condensing_unit_present: null,
            electrical_wiring_type_other_description: null,
            solar_panel_type: null,
            solar_panel_type_other_description: null,
            smart_home_features: null,
            smart_home_features_other_description: null,
            hvac_unit_condition: null,
            hvac_unit_issues: null,
          },
          hvac_system_configuration: b.HeatAir === 'HEAT & COOLING PKG' ? 'PackagedUnit' : 'SplitSystem',
        },
        'utility_' + n,
      )
      await link('layout_has_utility', layout, u)
      if (rows.length === 1) await link('property_has_utility', 'property', u)
    }
    if (residential && Number.isInteger(b.NoBeds) && b.NoBeds > 0 && b.NoBeds <= 50) {
      for (let j = 1; j <= b.NoBeds; j++) {
        const room = await emit(
          'layout',
          {
            ...layoutDefaults,
            is_exterior: false,
            is_finished: true,
            space_type: 'Bedroom',
            space_type_index: n + '.' + j,
            building_number: n,
          },
          'layout_bed_' + n + '_' + j,
        )
        await link('layout_has_layout', layout, room)
      }
    }
  }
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
