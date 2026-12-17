const root = 'https://services5.arcgis.com/ROBnTHSNjoZ2Wm1P/arcgis/rest/services/'
const parcels = root + 'Parcels/FeatureServer/0/query'
const city = 'https://gismaps.oaklandca.gov/server/rest/services/Oakland_Parcels/MapServer/0/query'
const transfers = root + 'Assessor_Office_Ownership_Transfer_List/FeatureServer/1/query'
function roll(year) {
  return (
    root +
    'Assessor_Office_Secured_Tax_Roll_' +
    year +
    '_to_' +
    (year + 1) +
    '/FeatureServer/' +
    (year === 2026 ? 6 : year === 2021 ? 1 : 0) +
    '/query'
  )
}
const text = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const aliases = {
  AVENUE: 'AVE',
  STREET: 'ST',
  DRIVE: 'DR',
  ROAD: 'RD',
  LANE: 'LN',
  PLACE: 'PL',
  TERRACE: 'TER',
  COURT: 'CT',
  CIRCLE: 'CIR',
  BOULEVARD: 'BLVD',
  PARKWAY: 'PKWY',
  HIGHWAY: 'HWY',
  TRAIL: 'TRL',
}
function street(line) {
  const words = text(line).replace(/\./g, '').split(' ')
  const last = words.length - 1
  if (last > 0 && Object.hasOwn(aliases, words[last])) words[last] = aliases[words[last]]
  return words.join(' ')
}
function address(row) {
  const parts = street(row.SitusStreetName).split(' ')
  const direction = /^(N|NE|E|SE|S|SW|W|NW)$/
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix =
    parts.length > 1 &&
    /^(AVE|ST|DR|RD|TER|LN|CT|WAY|PL|BLVD|CIR|TRL|PKWY|CMN|PLZ|LOOP|SQ|HWY|PT|PATH|WALK|ROW|ALY|VW|CV|GLN|RDG|HTS|VIS|XING|EXPY|RUN|PARK|BND|HL|GRV|CRK)$/.test(
      parts[parts.length - 1],
    )
      ? parts.pop()
      : null
  const number = text(row.SitusStreetNumber),
    city = text(row.SitusCity),
    zip = text(row.SitusZip)
  if (!number || !parts.join(' ') || !city || !/^\d{5}$/.test(zip))
    throw Error('Incomplete Alameda situs')
  return {
    street_number: number,
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: text(row.SitusUnit) || null,
    route_number: null,
    city_name: city,
    county_name: 'Alameda',
    state_code: 'CA',
    country_code: 'US',
    postal_code: zip,
    plus_four_postal_code: /^\d{4}$/.test(text(row.SitusZip_4)) ? text(row.SitusZip_4) : null,
  }
}

function checkSite(row, number, line, unit, city, zip) {
  if (
    text(number) !== text(row.SitusStreetNumber) ||
    street(line) !== street(row.SitusStreetName) ||
    text(unit) !== text(row.SitusUnit) ||
    text(city) !== text(row.SitusCity) ||
    text(zip) !== text(row.SitusZip)
  )
    throw Error('Conflicting property address or unit')
}
function propertyFor(row) {
  const value = {
    parcel_identifier: row.APN,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  // Assessor use labels SFR, 2plex/duplex and Condo-Res.
  if (['1100', '2200', '7300'].includes(row.UseCode)) {
    value.property_usage_type = 'Residential'
    if (row.UseCode === '2200') value.structure_form = 'Duplex'
    if (row.UseCode === '7300') value.property_type = 'Unit'
  }
  return value
}

// PC fields describe the assessor's building inventory, not a permit.
// Do not allocate aggregate floor area across several buildings.
function buildingInfo(b) {
  if (
    !b ||
    b.PC_NO_BUILDINGS !== 1 ||
    !/^\d{4}$/.test(text(b.PC_BLDG_YEAR)) ||
    +b.PC_BLDG_YEAR < 1700 ||
    +b.PC_BLDG_YEAR > new Date().getUTCFullYear() ||
    !(b.PC_BLDG_AREA > 0)
  )
    return null
  return {
    structure: {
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
      number_of_buildings: b.PC_NO_BUILDINGS,
      number_of_stories: b.PC_NO_STORIES > 0 ? b.PC_NO_STORIES : null,
    },
    // Building describes the completed enclosed improvement as a whole,
    // not the finish or livability of each room.
    layout: {
      flooring_material_type: null,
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
      space_type: 'Building',
      space_type_index: '1',
      is_finished: true,
      is_exterior: false,
      size_square_feet: b.PC_BLDG_AREA,
      total_area_sq_ft: b.PC_BLDG_AREA,
      built_year: +b.PC_BLDG_YEAR,
      building_number: 1,
    },
  }
}

// Each side of a transfer may have several rows. Identify a recording by
// its year and six-digit series, never just by its date or price.
function history(row, entries) {
  const records = new Map()
  for (const { attributes: r } of entries) {
    if (
      r.sort_apn !== row.SortParcel ||
      text(r.state_cd) !== 'CA' ||
      (text(r.unit_desig) && !text(r.unit_num))
    )
      throw Error('Transfer parcel key mismatch')
    checkSite(
      row,
      r.street_num,
      [r.pre_dir, r.street_name, r.street_suffix, r.post_dir].map(text).filter(Boolean).join(' '),
      r.unit_num,
      r.city_name,
      r.zip_cd,
    )
    const prefix = text(r.doc_prefix),
      series = text(r.doc_series)
    if (
      !/^\d{4}$/.test(prefix) ||
      !/^\d{1,6}$/.test(series) ||
      !Number.isFinite(r.transfer_dt) ||
      !Number.isFinite(r.doc_dt)
    )
      throw Error('Unidentified transfer')
    const instrument = prefix + series.padStart(6, '0')
    const date = new Date(r.transfer_dt).toISOString().slice(0, 10)
    const recorded = new Date(r.doc_dt).toISOString().slice(0, 10)
    if (!recorded.startsWith(prefix)) throw Error('Recording year mismatch')
    const sale = { ownership_transfer_date: date }
    // Assessor's transfer-tax indication, only for a single parcel.
    const price = text(r.value_from_trans_tax)
    if (text(r.doc_parcel_count) === '1' && /^\d+(?:\.\d+)?$/.test(price) && +price > 0)
      sale.purchase_price_amount = +price
    const item = { instrument, recorded, sale }
    if (records.has(instrument) && JSON.stringify(records.get(instrument)) !== JSON.stringify(item))
      throw Error('Conflicting transfer rows')
    records.set(instrument, item)
  }
  return [...records.values()].sort(
    (a, b) =>
      b.sale.ownership_transfer_date.localeCompare(a.sale.ownership_transfer_date) ||
      b.instrument.localeCompare(a.instrument),
  )
}

function assessment(row, entries, year) {
  if (entries.length !== 1) throw Error('Ambiguous secured roll')
  const r = entries[0].attributes
  if (r.Sort_Parcel !== row.SortParcel) throw Error('Roll sort key mismatch')
  checkSite(
    row,
    r.Situs_Street_Number,
    r.Situs_Street_Name,
    r.Situs_Unit,
    r.Situs_City,
    r.Situs_Zip,
  )
  const { Land, Imps, HOEX, OTEX, Total_Net_Value } = r
  if (![Land, Imps, HOEX, OTEX, Total_Net_Value].every(Number.isFinite))
    throw Error('Incomplete secured roll')
  const value = {
    tax_year: year,
    property_building_amount: Imps,
    property_land_amount: Land,
    property_exemption_amount: HOEX + OTEX,
    property_taxable_value_amount: Total_Net_Value,
    monthly_tax_amount: null,
    period_start_date: year + '-07-01',
    period_end_date: year + 1 + '-06-30',
  }
  // Reconcile the gross amount before reporting it. Special assessments and
  // personal property can prevent a simple land + improvement reconciliation.
  if (Total_Net_Value + HOEX + OTEX === Land + Imps)
    value.property_assessed_value_amount = Land + Imps
  return value
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  function request(name) {
    const matches = captures.filter((c) => c.name === name)
    if (matches.length !== 1) throw Error('Expected one capture ' + name)
    return matches[0].request
  }
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const key = 'source_http_request_' + name
    await writeJson(key, request(name))
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
  }
  async function emit(name, value, origin, type = name) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + origin)
  }
  const id = /^APN='(\d{1,3}[A-Z]?-\d{1,4}-\d{1,3}(?:-\d{1,2})?)'$/.exec(
    request('parcel').multiValueQueryString.where[0],
  )?.[1]
  if (
    !id ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    (input.parcel_id && input.parcel_id !== id)
  )
    throw Error('Parcel input mismatch')
  async function features(name, url, key) {
    const r = request(name)
    const d = JSON.parse(await readCapture(name))
    if (
      r.url !== url ||
      r.multiValueQueryString.where[0] !== key + "='" + id + "'" ||
      d.error ||
      d.exceededTransferLimit ||
      !Array.isArray(d.features) ||
      d.features.some((x) => text(x.attributes[key]) !== id)
    )
      throw Error('Invalid ' + name + ' response or parcel mismatch')
    await source(name)
    return d.features
  }
  const data = await features('parcel', parcels, 'APN')
  if (data.length !== 1) throw Error('Ambiguous Alameda parcel')
  const feature = data[0],
    row = feature.attributes
  if (row.PrintParcel !== id || row.APN_SORT !== row.SortParcel || row.APN !== id)
    throw Error('Print parcel mismatch')
  const site = address(row)
  if (
    !site.unit_identifier &&
    text(row.SitusAddress) !==
      text([row.SitusStreetNumber, row.SitusStreetName, row.SitusCity, row.SitusZip].join(' '))
  )
    throw Error('Conflicting county situs')
  await emit('normalized_address', site, 'parcel')

  await emit('parcel', { parcel_identifier: id }, 'parcel')

  const property = propertyFor(row)
  let b
  if (site.city_name === 'OAKLAND') {
    const buildings = await features('building', city, 'PRINTPARCEL')
    if (buildings.length > 1) throw Error('Ambiguous city parcel')
    b = buildings[0]?.attributes
    if (b) {
      if (
        text(b.FORMAT_PARCEL) !== id ||
        b.SORTPARCEL !== row.SortParcel ||
        text(b.USE_CODE) !== text(row.UseCode)
      )
        throw Error('City APN mismatch')
      checkSite(
        row,
        b.SITUS_HOUSE_NUMBER_A,
        b.SITUS_STREET_NAME,
        b.SITUS_UNIT,
        b.SITUS_CITY,
        b.SITUS_ZIP_CODE_5,
      )
      if (b.PC_NO_UNITS > 0) property.number_of_units = b.PC_NO_UNITS
    }
  }
  const info = buildingInfo(b)
  if (info) {
    property.property_structure_built_year = info.layout.built_year
    property.build_status = 'Improved'
  }

  await emit('property', property, 'parcel')

  const center = feature.centroid
  if (!(center?.x > -123 && center.x < -121 && center.y > 37 && center.y < 39))
    throw Error('Expected Alameda geographic centroid')
  await emit(
    'location',
    {
      latitude: center.y,
      longitude: center.x,
      block: null,
      section: null,
      township: null,
      range: null,
    },
    'parcel',
  )
  await link('property_has_location', 'property', 'location')
  await link('property_has_address', 'property', 'normalized_address')

  const sales = history(row, await features('sales', transfers, 'apn'))
  for (const { instrument, sale } of sales) {
    const name = 'sales_history_' + instrument,
      deed = 'deed_' + instrument
    await emit(name, sale, 'sales', 'sales_history')
    await emit(deed, { instrument_number: instrument }, 'sales', 'deed')
    await link('property_has_sales_history', 'property', name)
    await link('sales_history_has_deed', name, deed)
  }
  // The transfer list has party roles but omits names. Attach an organization
  // from Oakland only to its exact latest document, never to older transfers.
  const owner = text(b?.OWNER_NAME)
  const latest = text(row.LatestDocument_Prefix) + text(row.LatestDocumentSeries)
  if (
    b &&
    /\b(?:LLC|INC|CORP|CORPORATION|LP|LLP|LTD|INVESTMENTS|INVESTMENTS GROUP)\.?$/.test(owner) &&
    !/\b(?:TRUST|TRUSTEE|TRS)\b/.test(owner) &&
    latest === text(b.LAST_DOCUMENT_YEAR) + text(b.LAST_DOCUMENT_NUMBER) &&
    sales.some((s) => s.instrument === latest)
  ) {
    await emit('company', { name: owner, sunbiz_document_number: null }, 'building')
    await link('sales_history_has_company', 'sales_history_' + latest, 'company')
    // A different mailing city cannot inherit the property county.
    const mail = /^(\d+[A-Z]?) (.+)$/.exec(text(b.MAILING_ADDRESS))
    const town = /^([A-Z '-]+) CA$/.exec(text(b.MAILING_ADDRESS_CITY_STATE))
    if (
      mail &&
      town &&
      /^\d{5}$/.test(text(b.MAILING_ADDRESS_ZIP_5)) &&
      text(b.MAILING_ADDRESS) === text(row.MailingAddressStreet) &&
      text(b.MAILING_ADDRESS_CITY_STATE) === text(row.MailingAddressCityState) &&
      text(b.MAILING_ADDRESS_UNIT) === text(row.MailingAddressUnit) &&
      text(b.MAILING_ADDRESS_ZIP_5) === text(row.MailingAddressZip)
    ) {
      const mailing = address({
        SitusStreetNumber: mail[1],
        SitusStreetName: mail[2],
        SitusUnit: b.MAILING_ADDRESS_UNIT,
        SitusCity: town[1],
        SitusZip: b.MAILING_ADDRESS_ZIP_5,
        SitusZip_4: b.MAILING_ADDRESS_ZIP_4,
      })
      delete mailing.county_name
      await emit('normalized_address_mailing', mailing, 'building', 'normalized_address')
      await link('company_has_mailing_address', 'company', 'normalized_address_mailing')
    }
  }

  if (b) await link('property_has_source_http_request', 'property', 'source_http_request_building')
  if (info) {
    await emit('structure', info.structure, 'building')
    await emit('layout', info.layout, 'building')
  }
  if (info) {
    await link('property_has_layout', 'property', 'layout')
    await link('property_has_structure', 'property', 'structure')
    await link('layout_has_structure', 'layout', 'structure')
    await emit(
      'property_improvement',
      {
        improvement_type:
          property.property_usage_type === 'Residential'
            ? 'ResidentialConstruction'
            : 'GeneralBuilding',
        improvement_status: 'Completed',
        completion_date: null,
        contractor_type: null,
      },
      'building',
    )
    await link('property_has_property_improvement', 'property', 'property_improvement')
  }
  if (Number.isInteger(b?.PC_LOT_SIZE) && b.PC_LOT_SIZE > 0) {
    await emit(
      'lot',
      {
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
        lot_type:
          b.PC_LOT_SIZE > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
        lot_area_sqft: b.PC_LOT_SIZE,
      },
      'building',
    )
    await link('property_has_lot', 'property', 'lot')
  }

  const current = await features('roll2026', roll(2026), 'Print_Parcel')
  if (current.length) {
    await emit('tax', assessment(row, current, 2026), 'roll2026')
    await link('property_has_tax', 'property', 'tax')
  }

  await link('property_has_parcel', 'property', 'parcel')
  const rings = feature.geometry?.rings
  if (rings?.length === 1) {
    const polygon = rings[0].map(([longitude, latitude]) => ({ latitude, longitude }))
    await emit('geometry', { polygon }, 'parcel')
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
}
