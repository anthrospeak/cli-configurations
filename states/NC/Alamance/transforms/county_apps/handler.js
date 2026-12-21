const endpoint =
  'https://apps.alamance-nc.com/arcgis/rest/services/Tax/AlamanceParcels/MapServer/0/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (
    p.GPIN !== id ||
    p.AKGPAR?.trim() !== id ||
    !/^[1-9]\d{5}$/.test(p.PIN) ||
    p.AKPAR_?.trim() !== p.PIN ||
    !p.CAKPSAD?.trim() ||
    !(p.AKPST_ > 0)
  )
    throw invalidSourceRecord;
  return p
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const suffixes =
  'Rd St Dr Hwy Ln Ct Pl Blvd Cir Ave Way Trl Ter Loop Pkwy Run Path Walk Trce Sq Aly Pt Cv Xing Ext Rdg Park'.split(
    ' ',
  )
const aliases = {
  ROAD: 'Rd',
  STREET: 'St',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  COURT: 'Ct',
  PLACE: 'Pl',
  AVENUE: 'Ave',
  CIRCLE: 'Cir',
  BOULEVARD: 'Blvd',
}
function address(street, city, state = 'NC', zip = '') {
  const line = clean(street)
  const placeholder =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NONE|NULL|VACANT|TBD|NA|N\/A|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNAVAILABLE|MULTIPLE|VARIOUS)\b/
  const secondary = /^(.+) (?:APT |UNIT |STE |SUITE |#)\s*([A-Z0-9-]+)$/.exec(
    line,
  )
  const words = (secondary ? secondary[1] : line).split(' ')
  const number = words.shift()
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = direction.test(words[0]) ? words.shift() : null
  const post = direction.test(words[words.length - 1]) ? words.pop() : null
  const last = words.pop()
  const suffix = aliases[last] || suffixes.find((x) => x.toUpperCase() === last)
  const name = words.join(' ')
  const locality = clean(city)
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|PO BOX|BOX)\b/.test(name) ||
    placeholder.test(line) ||
    (secondary && !/^[A-Z0-9][A-Z0-9-]*$/.test(secondary[2])) ||
    (locality &&
      (!/^[A-Z][A-Z '-]*$/.test(locality) || placeholder.test(locality))) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  const plus = zip.replace('-', '').slice(5)
  return {
    country_code: 'US',
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: secondary?.[2] || null,
    city_name: locality || null,
    state_code: state,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
function site(street, cityCode) {
  // A county jurisdiction in City Code Desc is not a situs city.
  const city = clean(cityCode)
  return {
    ...address(
      street,
      /^(ALAMANCE COUNTY|COUNTY OF ALAMANCE)$/.test(city) ? '' : city,
    ),
    county_name: 'Alamance',
  }
}

const captureName = 'parcel'
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== captureName)
    throw invalidSourceRecord;
  const request = captures[0].request
  if (request.method !== 'GET') throw Error('Unexpected method')
  const data = JSON.parse(await readCapture(captureName))
  let sequence = 0
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + ++sequence, from, to })
  async function put(type, body, key = type) {
    await writeJson(key, body)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  await writeJson('source_http_request', request)
  const where = request.multiValueQueryString?.where
  const id = /^GPIN='((?!0{10})\d{10})'$/.exec(where?.[0])?.[1]
  if (
    !id ||
    request.url !== endpoint ||
    where.length !== 1 ||
    [input.parcel?.parcel_identifier, input.captures.request_identifier].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  const p = parcel(data, id)
  const line = clean(p.CAKPSAD)
  const parts = [
    String(p.AKPST_) + clean(p.AKPSSX),
    p.AKPDIR,
    p.AKPSTN,
    p.AKPSTP,
    p.AKPDSX,
  ]
    .map(clean)
    .filter(Boolean)
  const unit = clean(p.AKPUN_).replace(/^(?:APT |STE |UNIT |SUITE |#)\s*/, '')
  const situs = site(line, p.XXCYDS)
  if (
    !clean(p.AKPSTN) ||
    !clean(p.AKPSTP) ||
    situs.street_name !== clean(p.AKPSTN) ||
    (situs.unit_identifier || '') !== unit ||
    line.replace(/ (?:APT |STE |UNIT |SUITE |#)\s*[A-Z0-9-]+$/, '') !==
      parts.join(' ')
  )
    throw invalidSourceRecord;
  await put('normalized_address', situs)
  const legal = [p.AKLAD1, p.AKLAD2, p.AKLAD3, p.AKLAD4]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const use = clean(p.XXDDC1)
  const year = p.AHACYR
  const mobile = use === 'MOBILE HOME REAL'
  const property = {
    parcel_identifier: p.GPIN,
    property_legal_description_text: legal || null,
    property_type: mobile
      ? 'ManufacturedHome'
      : year > 0
        ? 'Building'
        : 'LandParcel',
  }
  if (year > 0) {
    if (!Number.isInteger(year) || year < 1000 || year > p.AKYEAR + 1)
      throw invalidSourceRecord;
    property.property_structure_built_year = year
  }
  if (clean(p.AKLAD1).endsWith(' SUBD'))
    property.subdivision = clean(p.AKLAD1).slice(0, -5)
  if (use === 'SINGLE FAMILY' || mobile)
    property.property_usage_type = 'Residential'
  if (use === 'SINGLE FAMILY' && year > 0) property.number_of_units = 1
  if (mobile)
    property.structure_form =
      clean(p.XXCCDS) === 'DOUBLE/MULTI-WIDE'
        ? 'ManufacturedHousingMultiWide'
        : 'MobileHome'
  if (year > 0 && p.XXCOMP === 100) property.build_status = 'Improved'
  else if (year > 0 && p.XXCOMP > 0 && p.XXCOMP < 100)
    property.build_status = 'UnderConstruction'
  else if (!year && !p.AKICFM && use === 'BUILDERS LOT')
    property.build_status = 'VacantLand'
  await put('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', {
    lot: /\b(?:LOT|LT) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
    township: clean(p.XXTWDS) || null,
    block: null,
    section: null,
    range: null,
    latitude: null,
    longitude: null,
  })
  await link('property_has_location', 'property', 'location')
  if (
    !Number.isInteger(p.AKYEAR) ||
    p.AKYEAR < 1901 ||
    p.AKYEAR > 9999 ||
    ![p.AKICAS, p.AKLCAS, p.XXTCAS, p.AKICFM, p.AKLCFM, p.JMTCTM].every(
      (x) => Number.isFinite(x) && x >= 0,
    ) ||
    p.AKICAS + p.AKLCAS !== p.XXTCAS ||
    p.AKICFM + p.AKLCFM !== p.JMTCTM
  )
    throw Error('Missing year or conflicting assessment components')
  const tax = {
    tax_year: p.AKYEAR,
    property_building_amount: p.AKICAS,
    property_land_amount: p.AKLCAS,
    property_assessed_value_amount: p.XXTCAS,
    property_market_value_amount: p.JMTCTM,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  // Zero taxable values coexist with positive tax owed on this service.
  if (p.XXTXVL > 0) tax.property_taxable_value_amount = p.XXTXVL
  if (p.CFTXOW > 0) tax.yearly_tax_amount = p.CFTXOW
  await put('tax', tax)
  await link('property_has_tax', 'property', 'tax')
  await put('parcel', { parcel_identifier: p.GPIN })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = data.features[0].geometry?.rings
  // The geometry class can represent a single exterior ring without holes.
  if (rings?.length === 1) {
    const points = rings[0]
    if (
      data.spatialReference?.wkid !== 4326 ||
      points.length < 4 ||
      points.some(([x, y]) => !(x < -75 && x > -85 && y > 33 && y < 37)) ||
      points[0][0] !== points[points.length - 1][0] ||
      points[0][1] !== points[points.length - 1][1]
    )
      throw Error('Invalid parcel geometry')
    await put('geometry', {
      polygon: points.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = p.AKACRD > 0 ? p.AKACRD : p.ACRES
  const sqft = Math.round(p['Shape.STArea()'])
  if (acres > 0 || sqft > 0) {
    const lot = {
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
    if (acres > 0) {
      lot.lot_size_acre = acres
      lot.lot_type =
        acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre'
    }
    if (sqft > 0) lot.lot_area_sqft = sqft
    await put('lot', lot)
    await link('property_has_lot', 'property', 'lot')
  }
  if (clean(p.XXDSDS)) {
    await put('tax_jurisdiction', {
      jurisdiction_name: clean(p.XXDSDS),
      jurisdiction_type: null,
    })
    await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction')
  }
  if (p.AMDTSL || p.DateSoldText || p.DateSold) {
    const raw = String(p.AMDTSL)
    if (
      !/^\d{8}$/.test(raw) ||
      raw <= '19000101' ||
      p.DateSoldText !== raw ||
      !Number.isFinite(p.DateSold) ||
      new Date(p.DateSold).toISOString().slice(0, 10).replace(/-/g, '') !==
        raw ||
      (p.AKYRDE && String(p.AKYRDE) !== raw.slice(0, 4))
    )
      throw invalidSourceRecord;
    const sale = {
      ownership_transfer_date: new Date(p.DateSold).toISOString().slice(0, 10),
    }
    if (p.AMSLAM > 0) sale.purchase_price_amount = p.AMSLAM
    await put('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    const book = clean(p.AMDBOK),
      page = clean(p.AMDPGE)
    if (book && page) {
      const deed = { book, page }
      const kind = {
        'WARRANTY DEED': 'Warranty Deed',
        'QUIT CLAIM DEED': 'Quitclaim Deed',
        'GIFT DEED': 'Gift Deed',
        'SPECIAL WARRANTY DEED': 'Special Warranty Deed',
      }[clean(p.XXSIDS)]
      if (kind) deed.deed_type = kind
      await put('deed', deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  // Owner mailing information has no bearing on the property situs.
  let mail
  try {
    const line = clean(p.OWADR1),
      second = clean(p.OWADR2)
    if (
      clean(p.OWCITY) &&
      clean(p.OWZIPA) &&
      !clean(p.OWADR3) &&
      !clean(p.OWADR4) &&
      (!second || line.startsWith('C/O '))
    )
      mail = address(second || line, p.OWCITY, clean(p.OWSTA), clean(p.OWZIPA))
  } catch {
    /* Unstructured or incomplete owner address remains in the capture. */
  }
  const title = (s) =>
    s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  let owners = 0
  for (const value of new Set([p.OWNAM1, p.OWNAM2, p.OWNAM3].map(clean))) {
    if (
      !value ||
      /\b(?:UNKNOWN|NONE|ET AL|HEIRS|ESTATE|TRUST|TRUSTEE|LIFE ESTATE|COUNTY|CITY OF)\b/.test(
        value,
      )
    )
      continue
    let type, owner
    if (/\b(?:LLC|CORP|INC|BANK|LLP|LTD|COMPANY|ASSOCIATION)\b/.test(value)) {
      type = 'company'
      owner = { name: value, sunbiz_document_number: null }
    } else {
      if (!/^[A-Z'-]+(?: [A-Z'-]+){1,3}$/.test(value)) continue
      const [last, first, ...middle] = value.split(' ')
      const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[
        middle[middle.length - 1]
      ]
      if (suffix) middle.pop()
      if (middle.length > 1) continue
      type = 'person'
      owner = {
        last_name: title(last),
        first_name: title(first),
        middle_name: middle.length ? title(middle[0]) : null,
        suffix_name: suffix || null,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      }
    }
    const key = await put(type, owner, type + '_' + ++owners)
    await link(type + '_has_property', key, 'property')
    if (mail) {
      if (owners === 1)
        await put('normalized_address', mail, 'normalized_address_mail')
      await link(type + '_has_mailing_address', key, 'normalized_address_mail')
    }
  }
  if (year > 0 && clean(p.AMMLTI) === '001' && p.XXCOMP === 100) {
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
    const style = {
      RANCH: 'Ranch',
      COLONIAL: 'Colonial',
      VICTORIAN: 'Victorian',
      CRAFTSMAN: 'Craftsman',
    }[clean(p.AHDESC)]
    if (style) structure.architectural_style_type = style
    if (p.XGSTPR > 0) structure.number_of_stories = p.XGSTPR
    structure.number_of_buildings = 1
    await put('structure', structure)
    await link('property_has_structure', 'property', 'structure')
    const utility = {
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
    }
    if (/^CENTRAL HEAT/.test(clean(p.XXHADS)))
      utility.heating_system_type = 'Central'
    if (clean(p.XXHADS) === 'CENTRAL HEAT & COOL')
      utility.cooling_system_type = 'CentralAir'
    if (utility.heating_system_type) {
      await put('utility', utility)
      await link('property_has_utility', 'property', 'utility')
    }
    let n = 0
    async function spaces(type, count, extra = {}) {
      if (!Number.isInteger(count) || count < 0 || count > 100)
        throw Error('Invalid space count')
      for (let i = 1; i <= count; i++) {
        const layout = {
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
        Object.assign(layout, {
          space_type: type,
          space_type_index: String(i),
          is_exterior: false,
          is_finished: true,
          ...extra,
        })
        const key = await put('layout', layout, 'layout_' + ++n)
        await link('property_has_layout', 'property', key)
        await link('layout_has_structure', key, 'structure')
        if (type === 'Building' && utility.heating_system_type)
          await link('layout_has_utility', key, 'utility')
      }
    }
    await spaces('Building', 1, {
      built_year: year,
      size_square_feet: p.AHFNAR > 0 ? p.AHFNAR : null,
    })
    await spaces('Bedroom', p.AHBED_ ?? 0)
    await spaces('Full Bathroom', p.AHBTH_ ?? 0)
    await spaces('Half Bathroom / Powder Room', p.XHHBTH ?? 0)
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
