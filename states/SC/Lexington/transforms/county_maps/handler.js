const url = 'https://maps.lex-co.com/agstserver/rest/services/Property/MapServer/4/query'
const validId = (id) =>
  typeof id === 'string' && /^\d{6}-\d{2}-\d{3}$/.test(id) && id !== '000000-00-000'
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const feature = data.features[0]
  const p = feature.attributes
  if (p?.TMS !== id || p.TMS_No_Dash !== id.replace(/-/g, '') || p.Restricted)
    throw invalidSourceRecord;
  return feature
}

const clean = (x) => (x ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const placeholder =
  /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE|KNOWN|FOUND)|NONE|NULL|TBD|VACANT|NO (?:NAME|ADDRESS|SITUS)|NA|N\/A|TBA|UNDETERMINED|UNNAMED|MISSING|NO PROPERTY ADDRESS|NO STREET|UNDISCLOSED|REDACTED|WITHHELD|RESTRICTED|MULTIPLE|PENDING|VARIOUS|ADDRESS PENDING)\b/
const suffixes = {
  STREET: 'St',
  ROAD: 'Rd',
  DRIVE: 'Dr',
  CIRCLE: 'Cir',
  LANE: 'Ln',
  AVENUE: 'Ave',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  HIGHWAY: 'Hwy',
  WAY: 'Way',
  RUN: 'Run',
  RIDGE: 'Rdg',
  TRACE: 'Trce',
  PATH: 'Path',
  PARKWAY: 'Pkwy',
  LOOP: 'Loop',
  COVE: 'Cv',
  POINT: 'Pt',
  PARK: 'Park',
  SQUARE: 'Sq',
  TERRACE: 'Ter',
  CROSSING: 'Xing',
  EXTENSION: 'Ext',
  PASS: 'Pass',
  WALK: 'Walk',
  GARDENS: 'Gdns',
  HILL: 'Hl',
  HILLS: 'Hls',
  BEND: 'Bnd',
  LANDING: 'Lndg',
  POINTE: 'Pt',
  TURNPIKE: 'Tpke',
}
function suffix(text) {
  return suffixes[text] || Object.values(suffixes).find((s) => s.toUpperCase() === text)
}
function address(num, street, ending, city, state, zip, extra, legal) {
  const unitPattern = /(?:^|\s)(?:(?:UNIT|APT|STE|SUITE)(?:\s+#?|#)|#)\s*([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const inline = street.match(unitPattern)
  const secondary = extra.match(unitPattern)
  if (
    (extra && (!secondary || secondary.index !== 0)) ||
    (inline && secondary && inline[1] !== secondary[1])
  )
    throw Error('Ambiguous additional address')
  const unit = inline?.[1] || secondary?.[1] || null
  if (inline) street = street.slice(0, inline.index)
  const legalUnits = [...legal.matchAll(/\bUNIT\s+#?([A-Z0-9-]+)\b/g)]
  if (
    (unit && /\bUNIT\s+[^ ]+\s*(?:&|,|\bAND\b)\s*[A-Z0-9]/.test(legal)) ||
    legalUnits.some((m) => m[1] !== unit) ||
    (unit && (/^0+$/.test(unit) || placeholder.test(unit)))
  )
    throw invalidSourceRecord;
  const words = street.split(' ')
  const dir = /^(?:N|S|E|W|NW|NE|SW|SE)$/
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null
  const post = !ending && words.length > 1 && dir.test(words.at(-1)) ? words.pop() : null
  let type = suffix(ending)
  if (ending && !type) throw Error('Unrecognized street suffix')
  if (!ending && words.length > 1 && suffix(words.at(-1))) type = suffix(words.pop())
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(num) ||
    !/^[A-Z0-9][A-Z0-9 '\-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /^\d+ /.test(name) ||
    /\b(?:APT|STE|UNIT|SUITE|BLDG|LOT|PO BOX|P O BOX|RR|N|E|W|S|NW|NE|SW|SE)\b/.test(name) ||
    !/^[A-Z][A-Z '\-]*$/.test(city) ||
    placeholder.test(name + ' ' + city) ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^(?!00000|99999)\d{5}(-\d{4})?$/.test(zip)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    city_name: city,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    street_number: num,
    street_name: name,
    street_suffix_type: type || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const q = req?.multiValueQueryString
  const id = /^TMS='([^']+)'$/.exec(q?.where?.[0])?.[1]
  if (
    !validId(id) ||
    captures.length !== 1 ||
    captures[0].name !== 'parcel' ||
    req.method !== 'GET' ||
    req.url !== url ||
    Object.keys(q).length !== (q.outSR ? 5 : 4) ||
    q.where.length !== 1 ||
    q.outFields?.join() !== '*' ||
    q.f?.join() !== 'json' ||
    q.returnGeometry?.join() !== 'true' ||
    q.outSR?.join() !== '4326' ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const { attributes: p, geometry } = parcel(data, id)
  if (clean(p.PropAddr_State) !== 'SC' || clean(p.PropAddr3))
    throw Error('Invalid state or multiple situs addresses')
  const legal = clean(p.Legal_1_2)
  const site = address(
    clean(p.PropAddr_Num),
    clean(p.PropAddr_Str),
    clean(p.PropAddr_Suf),
    clean(p.PropAddr_City),
    clean(p.PropAddr_State),
    clean(p.PropAddr_Zip),
    clean(p.PropAddr2),
    [legal, clean(p.Legal_3)].join(' '),
  )
  site.county_name = 'Lexington'
  if (
    site.unit_identifier &&
    /CONDOMINIUM/.test(clean(p.PropTypeDesc)) &&
    /\bUNIT\b/.test(legal) &&
    !/\bUNIT\s+#?[A-Z0-9-]+\b/.test(legal)
  )
    throw invalidSourceRecord;
  if (/CONDOMINIUM/.test(clean(p.PropTypeDesc)) && !site.unit_identifier)
    throw invalidSourceRecord;
  let index = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++index })
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.parcel,
  )
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text:
      [p.Legal_1_2, p.Legal_3]
        .map((s) => s?.trim())
        .filter(Boolean)
        .join(' ') || null,
  }
  const sub = legal.match(/^(.+?) LOT [\w-]+(?: BLK [\w-]+)?$/)
  if (sub && !/^(?:PT|PART|TRACT|PORTION|PARCEL)\b/.test(sub[1])) property.subdivision = sub[1]
  if (clean(p.Zoning)) property.zoning = clean(p.Zoning)
  const use = clean(p.PropTypeDesc)
  if (/\bRESIDENTIAL\b/.test(use)) property.property_usage_type = 'Residential'
  else if (/\bCOMMERCIAL\b/.test(use)) property.property_usage_type = 'Commercial'
  else if (/\bINDUSTRIAL\b/.test(use)) property.property_usage_type = 'Industrial'
  else if (p.AG === 'AG YES') property.property_usage_type = 'Agricultural'
  const years = [...new Set([p.YearBuilt, p.ComYearBuilt].filter(Boolean))]
  if (years.some((y) => !Number.isInteger(y) || y < 1600 || y >= 3000))
    throw invalidSourceRecord;
  if (years.length === 1) property.property_structure_built_year = years[0]
  if (/\bIMPROVED\b/.test(use) || years.length) property.build_status = 'Improved'
  if (/\bVACANT\b/.test(use)) {
    if (years.length) throw invalidSourceRecord;
    property.build_status = 'VacantLand'
  }
  if (Number.isInteger(p.SqftLA) && p.SqftLA >= 10) property.livable_floor_area = String(p.SqftLA)
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const lot = clean(p.Lot_Number) || null
  const legalLot = legal.match(/\bLOT ([A-Z0-9-]+)\b/)?.[1]
  if (lot && legalLot && lot !== legalLot) throw invalidSourceRecord;
  const inBounds = (lon, lat) =>
    Number.isFinite(lat) && Number.isFinite(lon) && lat > 33 && lat < 35 && lon > -82 && lon < -80
  if (!inBounds(p.Long_Cntrd, p.Lat_Cntrd)) throw Error('Invalid centroid')
  await emit('location', {
    township: null,
    section: null,
    range: null,
    lot: lot || legalLot || null,
    block: legal.match(/\b(?:BLK|BLOCK) ([A-Z0-9-]+)\b/)?.[1] || null,
    latitude: p.Lat_Cntrd,
    longitude: p.Long_Cntrd,
  })
  await link('property_has_location', 'property', 'location')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (data.spatialReference?.wkid !== 4326 || geometry?.rings?.length !== 1)
    throw invalidSourceRecord;
  const polygon = geometry.rings[0].map(([longitude, latitude]) => {
    if (!inBounds(longitude, latitude)) throw invalidSourceRecord;
    return { longitude, latitude }
  })
  if (
    polygon.length < 4 ||
    polygon[0].latitude !== polygon.at(-1).latitude ||
    polygon[0].longitude !== polygon.at(-1).longitude
  )
    throw invalidSourceRecord;
  await emit('geometry', { polygon })
  await link('parcel_has_geometry', 'parcel', 'geometry')
  const blank = (keys) => Object.fromEntries(keys.split(' ').map((k) => [k, null]))
  const acres = p.Acres > 0 ? p.Acres : p.Legal_Area > 0 ? p.Legal_Area : p.Calc_Area
  if (Number.isFinite(acres) && acres > 0) {
    const area = blank(
      'lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues',
    )
    area.lot_size_acre = acres
    area.lot_area_sqft = Math.round(acres * 43560) || null
    await emit('lot', area)
    await link('property_has_lot', 'property', 'lot')
  }
  const wall = {
    'BRICK VENEER': 'Brick',
    BRICK: 'Brick',
    'WOOD EXTERIOR': 'Wood Siding',
    'VINYL SIDING': 'Vinyl Siding',
    STUCCO: 'Stucco',
    'CONCRETE BLOCK': 'Concrete Block',
  }[clean(p.ConstDesc)]
  const stories = Number(p.Stories)
  if (wall || stories > 0) {
    const structure = blank(
      'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
    )
    if (wall) structure.exterior_wall_material_primary = wall
    if (stories > 0 && Number.isFinite(stories)) structure.number_of_stories = stories
    await emit('structure', structure)
    await link('property_has_structure', 'property', 'structure')
  }
  if (clean(p.HeatDesc) === 'CENTRAL HEAT AND AIR') {
    const utility = blank(
      'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
    )
    utility.heating_system_type = 'Central'
    utility.cooling_system_type = 'CentralAir'
    await emit('utility', utility)
    await link('property_has_utility', 'property', 'utility')
  }
  // Owner is a snapshot, not necessarily a party to the reported transfer.
  const owner = clean(p.Owner)
  const people = owner.match(
    /^([A-Z'-]+), ([A-Z'-]+)(?: ([A-Z'-]+))?(?: & ([A-Z'-]+)(?: ([A-Z'-]+))?)?$/,
  )
  const title = (s) => s?.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) || null
  const owners = []
  if (
    !placeholder.test(owner) &&
    !/(?:\/|\b(?:ETAL|ET AL|HEIRS|TRUST|ESTATE|JR|SR|II|III|AND|OR|C\/O)\b)/.test(owner)
  ) {
    if (
      /\b(?:LLC|INC|CORP|CORPORATION|LTD|LP|LLP|COMPANY)\.?$/.test(owner) &&
      !/(?:LLC|INC|CORP)\b.*&/.test(owner)
    ) {
      owners.push(['company', { name: owner, sunbiz_document_number: null }])
    } else if (people) {
      for (const i of [2, 4])
        if (people[i])
          owners.push([
            'person',
            {
              ...blank(
                'birth_date first_name last_name middle_name prefix_name suffix_name us_citizenship_status veteran_status',
              ),
              last_name: title(people[1]),
              first_name: title(people[i]),
              middle_name: title(people[i + 1]),
            },
          ])
    }
  }
  let mailKey
  const mailing = clean(p.MailAddr).match(/^(\d+[A-Z]?) (.+)$/)
  if (owners.length && mailing && !clean(p.MailAddr3)) {
    let mail
    try {
      mail = address(
        mailing[1],
        mailing[2],
        '',
        clean(p.MailAddr_City),
        clean(p.MailAddr_State),
        clean(p.MailAddr_Zip) + (clean(p.MailAddr_Zip4) ? '-' + clean(p.MailAddr_Zip4) : ''),
        clean(p.MailAddr2),
        '',
      )
    } catch {
      // Leave ambiguous or unsupported mailing formats solely in the capture.
    }
    if (mail) {
      if (Object.keys(mail).every((k) => mail[k] === site[k])) mailKey = 'normalized_address'
      else {
        mailKey = 'normalized_address_mail'
        await emit('normalized_address', mail, mailKey)
      }
    }
  }
  for (const [i, [type, value]] of owners.entries()) {
    const key = type + '_' + (i + 1)
    await emit(type, value, key)
    await link(type + '_has_property', key, 'property')
    if (mailKey) await link(type + '_has_mailing_address', key, mailKey)
  }
  // The GIS layer publishes only a single CAMA sale. Tax map and plat
  // references are separate records, not the sale's recording coordinates.
  if (p.SaleDate != null) {
    if (!Number.isInteger(p.SaleDate)) throw Error('Invalid transfer timestamp')
    const stamp = new Date(p.SaleDate)
    const date = stamp.toISOString().slice(0, 10)
    if (
      ![4, 5].includes(stamp.getUTCHours()) ||
      stamp.getUTCMinutes() ||
      stamp.getUTCSeconds() ||
      stamp.getUTCMilliseconds() ||
      date < '1700-01-01' ||
      date > '2999-12-31' ||
      ['1899-12-30', '1900-01-01', '1970-01-01'].includes(date)
    )
      throw invalidSourceRecord;
    const sale = { ownership_transfer_date: date }
    if (p.SalePrice != null && (!Number.isFinite(p.SalePrice) || p.SalePrice < 0))
      throw Error('Invalid sale price')
    const multiple =
      /\b(?:MULTI(?:PLE)?[- ]?(?:PARCELS?|LOTS?)|BULK|PACKAGE|COMBINED|GROUP SALE|PART OF SALE|\d+ PARCELS|MULTIPLE TMS)\b/i
    if (p.SalePrice > 0 && !multiple.test([p.Legal_1_2, p.Legal_3, p.Valid, p.ReasDesc].join(' ')))
      sale.purchase_price_amount = p.SalePrice
    await emit('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    const book = clean(p.CAMA_DeedBook),
      page = clean(p.CAMA_DeedPage)
    if (book && page && !placeholder.test(book + ' ' + page)) {
      await emit('deed', { book, page })
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  const year = p.TaxYearValues
  if (!Number.isInteger(year) || year < 1900 || year > 2999) throw invalidSourceRecord;
  const tax = {
    tax_year: year,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  const amounts = {
    TaxableLand: 'property_land_amount',
    TaxableBldg: 'property_building_amount',
    TaxableTotal: 'property_taxable_value_amount',
    AsmtTotal: 'property_assessed_value_amount',
    MktTotal: 'property_market_value_amount',
  }
  let populated = false
  for (const key of [...Object.keys(amounts), 'AsmtLand', 'AsmtBldg', 'HSEXPASMT', 'LREXPASMT']) {
    if (p[key] == null) continue
    if (!Number.isFinite(p[key]) || p[key] < 0) throw Error('Invalid amount ' + key)
    if (amounts[key]) {
      tax[amounts[key]] = p[key]
      if (p[key] > 0) populated = true
    }
  }
  if (!populated) throw Error('No assessment values')
  for (const prefix of ['Taxable', 'Asmt']) {
    const [land, bldg, total] = ['Land', 'Bldg', 'Total'].map((x) => p[prefix + x])
    if ([land, bldg, total].every(Number.isFinite) && Math.abs(land + bldg - total) > 1)
      throw Error('Conflicting ' + prefix + ' totals')
  }
  await emit('tax', tax)
  await link('property_has_tax', 'property', 'tax')
  if (p.TaxDist) {
    await emit('tax_jurisdiction', {
      jurisdiction_name: 'Lexington County Tax District ' + clean(p.TaxDist),
      jurisdiction_type: null,
    })
    await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction')
  }
  // Residency and homestead may apply to different levies. Never sum them.
  for (const key of ['HSEXPASMT', 'LREXPASMT']) {
    if (!p.TaxDist || !(p[key] > 0)) continue
    const name = 'tax_exemption_' + key.toLowerCase()
    await emit(
      'tax_exemption',
      {
        tax_year: year,
        exemption_type: key === 'HSEXPASMT' ? 'Homestead' : null,
        exemption_value: p[key],
      },
      name,
    )
    await link('tax_jurisdiction_has_tax_exemption', 'tax_jurisdiction', name)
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
