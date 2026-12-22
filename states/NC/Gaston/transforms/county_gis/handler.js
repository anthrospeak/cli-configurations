const endpoint =
  'https://gis.gastoncountync.gov/publicgis/rest/services/PublicGIS/Parcels/MapServer/11/query'
const clean = (value) =>
  String(value ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
const suffixes = {
  ROAD: 'Rd',
  STREET: 'St',
  LANE: 'Ln',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  AVENUE: 'Ave',
  TERRACE: 'Ter',
  CIRCLE: 'Cir',
  HIGHWAY: 'Hwy',
  DRIVE: 'Dr',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  LOOP: 'Loop',
  WAY: 'Way',
  RUN: 'Run',
  PATH: 'Path',
  WALK: 'Walk',
  CROSSING: 'Xing',
  RIDGE: 'Rdg',
  TRACE: 'Trce',
  ALLEY: 'Aly',
  SQUARE: 'Sq',
  POINT: 'Pt',
  EXTENSION: 'Ext',
  COVE: 'Cv',
}
function address(street, city, state, zip, unit = '') {
  const line = clean(street).replace(/\./g, '')
  const secondary = /^(.+) (?:SUITE |STE |APT |UNIT |#)\s*([A-Z0-9-]+)$/.exec(line)
  if (secondary && clean(unit)) throw invalidSourceRecord;
  const parts = (secondary ? secondary[1] : line).split(' ')
  const unitId = secondary ? secondary[2] : clean(unit).replace(/^#/, '')
  const placeholder =
    /\b(?:UNK|UNKNOWN|NONE|NULL|UNASSIGNED|UNNAMED|TBD|NA|N\/A|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|VACANT)\b/
  const number = parts.shift()
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes[last] || Object.values(suffixes).find((x) => x.toUpperCase() === last)
  if (
    !/^(?!0+[A-Z]?$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !parts.length ||
    typeof city !== 'string' ||
    !/^[A-Z][A-Z '.-]*$/.test(clean(city)) ||
    placeholder.test(clean(city)) ||
    placeholder.test(line) ||
    !/^[A-Z0-9 '-]+$/.test(parts.join(' ')) ||
    !/[A-Z0-9]/.test(parts.join(' ')) ||
    (unitId && (!/^[A-Z0-9-]+$/.test(unitId) || placeholder.test(unitId))) ||
    /^(?:00000|99999)/.test(zip) ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^\d{5}(?:-?\d{4})?$/.test(zip) ||
    /\b(?:UNIT|APT|STE)\b|#/.test(parts.join(' '))
  )
    throw invalidSourceRecord;
  const plus = String(zip).replace('-', '').slice(5)
  return {
    country_code: 'US',
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unitId || null,
    city_name: clean(city),
    state_code: state,
    postal_code: String(zip).slice(0, 5),
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
function readParcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (
    !p ||
    p.PIN !== id ||
    !/^\d{4}-\d{2}-\d{4}$/.test(id) ||
    p.AKPAR !== p.PID ||
    typeof p.AKPAR !== 'string' ||
    !/^[0-9]+$/.test(p.AKPAR) ||
    /^0+$/.test(p.AKPAR) ||
    p.STATE !== 'NC' ||
    clean(p.WHOLE_ADDRESS) !== clean(p.PHYSSTRADD)
  )
    throw invalidSourceRecord;
  const situs = { ...address(p.PHYSSTRADD, p.POSTAL, p.STATE, p.ZIP), county_name: 'Gaston' }
  return { p, situs }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'parcel')
    throw invalidSourceRecord;
  const request = captures[0].request
  // The record is one row split out of a page of the whole layer.
  const id = input.parcel?.parcel_identifier
  const where = request.multiValueQueryString?.where
  if (
    request.method !== 'GET' ||
    request.url !== endpoint ||
    where?.length !== 1 ||
    !(where[0] === '1=1' || /^(?:PIN IN \([0-9',-]+\)|(?:\(PIN IN \([0-9',-]+\)\) AND )?OBJECTID > \d+)$/.test(where[0])) ||
    !id
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const { p, situs } = readParcel(data, id)
  let sequence = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++sequence, from, to })
  async function put(type, data, name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await put('normalized_address', situs)
  const legal = clean(p.LEGDESC_1)
  const lots = /^(.*?)\s+(?:BLK (\S+) )?L (\S+)\s/.exec(legal)
  const manufactured = /MANUFACTURED/i.test(p.DESC1_DESC)
  const residential = p.property_use === 'RES' || manufactured
  const property = {
    parcel_identifier: id,
    property_legal_description_text: legal || null,
    property_type: manufactured ? 'ManufacturedHome' : p.YEARBLT > 0 ? 'Building' : 'LandParcel',
  }
  if (p.VacantImpro === 'Improved') property.build_status = 'Improved'
  if (p.VacantImpro === 'Vacant' && !p.YEARBLT) property.build_status = 'VacantLand'
  if (residential) property.property_usage_type = 'Residential'
  if (p.DESC1_DESC === 'Residential 1 Family' && p.VacantImpro === 'Improved')
    property.number_of_units = 1
  if (manufactured)
    property.structure_form = /MULT/i.test(p.DESC1_DESC)
      ? 'ManufacturedHousingMultiWide'
      : 'ManufacturedHousing'
  if (p.YEARBLT > 0) property.property_structure_built_year = p.YEARBLT
  if (lots?.[1] && lots[1] !== '.') property.subdivision = lots[1]
  await put('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  await put('location', {
    latitude: p.Latitude,
    longitude: p.Longitude,
    block: lots?.[2] || null,
    lot: lots?.[3] || null,
    range: null,
    section: null,
    township: null,
  })
  await link('property_has_location', 'property', 'location')
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  const rings = data.features[0].geometry?.rings
  // The target holds a single exterior ring. Preserve holes and multipart geometry in the capture.
  if (rings?.length === 1) {
    const points = rings[0]
    const first = points[0]
    const last = points[points.length - 1]
    if (
      data.spatialReference?.wkid !== 4326 ||
      points.length < 4 ||
      first[0] !== last[0] ||
      first[1] !== last[1] ||
      points.some(
        ([x, y]) =>
          !Number.isFinite(x) || Math.abs(x) > 180 || !Number.isFinite(y) || Math.abs(y) > 90,
      )
    )
      throw Error('Invalid parcel boundary')
    await put('geometry', {
      polygon: points.map(([longitude, latitude]) => ({ longitude, latitude })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const sqft = Math.round(p['Shape.STArea()'])
  const acres = p.DEEDAC > 0 ? p.DEEDAC : p.CALCAC
  if (acres > 0 || sqft > 0) {
    await put('lot', {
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
      lot_size_acre: acres > 0 ? acres : null,
      lot_area_sqft: sqft > 0 ? sqft : null,
      lot_type:
        acres > 0
          ? acres > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre'
          : null,
    })
    await link('property_has_lot', 'property', 'lot')
  }
  const title = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
  let mail
  try {
    let line = clean(p.CURR_ADDR1),
      unit = clean(p.CURR_ADDR2)
    if (/^C\/O /.test(line)) {
      line = unit
      unit = ''
    }
    mail = address(
      line,
      p.CURR_CITY,
      p.CURR_STATE,
      p.CURR_ZIPCODE,
      unit.replace(/^(?:SUITE|STE|APT|UNIT) /, ''),
    )
  } catch {
    /* PO boxes and ambiguous address lines are retained verbatim in the capture. */
  }
  let i = 0
  for (const raw of new Set([p.CURR_NAME1, p.CURR_NAME2])) {
    const name = clean(raw).replace(/(?: W\/ROS| &| LIFE ESTATE)$/, '')
    if (!name || /\b(?:UNKNOWN|UNAVAILABLE|NONE|NULL|UNASSIGNED)\b/.test(name)) continue
    let type, data
    if (/\b(?:LLC|INC|CORP|LTD|LLP|LP|BANK|ASSOCIATION|COMPANY|CREDIT UNION)\b/.test(name)) {
      type = 'company'
      data = { name, sunbiz_document_number: null }
    } else {
      if (
        !/^[A-Z'-]+(?: [A-Z'-]+){1,3}$/.test(name) ||
        /\b(?:TRUST|TRUSTEE|HEIRS|ESTATE|ET AL|COUNTY)\b/.test(name)
      )
        continue
      const [last, first, ...rest] = name.split(' ')
      const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[rest[rest.length - 1]]
      if (suffix) rest.pop()
      type = 'person'
      data = {
        birth_date: null,
        prefix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
        first_name: title(first),
        last_name: title(last),
        middle_name: rest.length ? title(rest.join(' ')) : null,
        suffix_name: suffix || null,
      }
    }
    const key = await put(type, data, type + '_' + ++i)
    await link(type + '_has_property', key, 'property')
    if (mail) {
      if (i === 1) await put('normalized_address', mail, 'normalized_address_mail')
      await link(type + '_has_mailing_address', key, 'normalized_address_mail')
    }
  }
  if (
    !Number.isInteger(p.parcel_year) ||
    p.parcel_year < 1000 ||
    p.parcel_year > 9999 ||
    p.FMV_TOTAL !== p.FMV_IMPRV + p.FMV_LAND ||
    ![p.FMV_IMPRV, p.FMV_LAND, p.FMV_TOTAL, p.TOTVAL].every((v) => Number.isFinite(v) && v >= 0)
  )
    throw Error('Missing or inconsistent tax roll values')
  await put('tax', {
    tax_year: p.parcel_year,
    property_building_amount: p.FMV_IMPRV,
    property_land_amount: p.FMV_LAND,
    property_market_value_amount: p.FMV_TOTAL,
    property_taxable_value_amount: p.TOTVAL,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  await link('property_has_tax', 'property', 'tax')
  if (clean(p.TAX_DISTRI)) {
    await put('tax_jurisdiction', {
      jurisdiction_name: p.TAX_DISTRI,
      jurisdiction_type: / CITY$/.test(p.TAX_DISTRI) ? 'Municipal' : null,
    })
    await link('tax_has_tax_jurisdiction', 'tax', 'tax_jurisdiction')
  }
  if (!p.SALEDATE && (p.SALE_YEAR || p.SALE_MTH || p.SALE_DAY || p.SALESAMT > 0))
    throw Error('Incomplete transfer date')
  if (p.SALEDATE) {
    const date = new Date(p.SALEDATE).toISOString().slice(0, 10)
    if (
      date !==
      [p.SALE_YEAR, String(p.SALE_MTH).padStart(2, '0'), String(p.SALE_DAY).padStart(2, '0')].join(
        '-',
      )
    )
      throw invalidSourceRecord;
    const sale = { ownership_transfer_date: date }
    // Zero commonly represents unavailable consideration on the CAMA roll.
    if (p.SALESAMT > 0) sale.purchase_price_amount = p.SALESAMT
    await put('sales_history', sale)
    await link('property_has_sales_history', 'property', 'sales_history')
    if (p.DEED_BOOK && p.DEED_PAGE) {
      const deed = { book: p.DEED_BOOK, page: p.DEED_PAGE }
      const kind = {
        WAR: 'Warranty Deed',
        WD: 'Warranty Deed',
        TRD: "Trustee's Deed",
        SWD: 'Special Warranty Deed',
        QCD: 'Quitclaim Deed',
      }[p.DEEDTYPE]
      if (kind) deed.deed_type = kind
      await put('deed', deed)
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  if (p.YEARBLT > 0 && p.SQFT > 0 && p.VacantImpro === 'Improved') {
    // Improved residential use and reported bedrooms or baths support a finished interior.
    // SQFT describes the principal building. Room areas and basement finish are unspecified.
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
    if (p.MULSTR === 'NO') structure.number_of_buildings = 1
    if (/^RANCH$/i.test(p.STRUCTTYPE)) structure.architectural_style_type = 'Ranch'
    if (structure.number_of_buildings || structure.architectural_style_type) {
      await put('structure', structure)
      await link('property_has_structure', 'property', 'structure')
    }
    if (!residential || !(p.XBEDRM > 0 || p.XBATHS > 0)) return
    let index = 0
    async function spaces(type, count, detail = {}) {
      if (!Number.isInteger(count) || count < 0 || count > 100) throw Error('Unexpected room count')
      for (let n = 1; n <= count; n++) {
        const name = 'layout_' + ++index
        await put(
          'layout',
          {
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
            space_type: type,
            space_type_index: String(n),
            is_exterior: false,
            is_finished: true,
            ...detail,
          },
          name,
        )
        await link('property_has_layout', 'property', name)
        if (structure.number_of_buildings || structure.architectural_style_type)
          await link('layout_has_structure', name, 'structure')
      }
    }
    await spaces('Building', 1, { size_square_feet: p.SQFT, built_year: p.YEARBLT })
    await spaces('Bedroom', p.XBEDRM ?? 0)
    await spaces('Full Bathroom', p.XBATHS ?? 0)
    await spaces('Half Bathroom / Powder Room', p.XHBATHS ?? 0)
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
