// Henrico County GIS, Tax Parcels and CAMA Data External. A GPIN can
// describe a condominium complex with several distinct CAMA accounts.
const url =
  'https://portal.henrico.gov/mapping/rest/services/Layers/Tax_Parcels_and_CAMA_Data_External/FeatureServer/0/query'
const valid = (id) =>
  typeof id === 'string' && /^[78]\d\d-\d{3}-\d{4}$/.test(id)
const query = (id) => ({
  where: ["GPIN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'],
  outSR: ['4326'],
  f: ['json'],
})
const clean = (v) =>
  v == null ? '' : v.trim().replace(/\s+/g, ' ').toUpperCase()
const bad =
  /\b(?:N A|NA|UNKNOWN|UNK|UNASSIGNED|NOT ASSIGNED|NO SITUS|NO SITE|NOT AVAILABLE|NOT PROVIDED|UNLOCATED|MISSING|NOT APPLICABLE|UNNAMED|UNADDRESSED|REDACTED|NONE|UNAVAILABLE|PENDING|NO (?:STREET|NAME|ADDRESS)|ADDRESS|VACANT|TBD|TBA|MULTIPLE|VARIOUS|TEST|NULL|UNDEFINED|PO BOX|P O BOX|X+)\b/
const suffixes =
  'Rds Blvd Lk Pike Ky Vw Curv Psge Ldg Mt Un Mdw Via Cor Kys Vl Pr Cv Isle Lgt Hbr Btm Hl Mews Hls Pnes Lgts Strm Hwy Trwy Skwy Is Est Vws Ave Exts Cvs Row Rte Fall Gtwy Wls Clb Frk Cpe Fwy Knls Rdg Jct Rst Spgs Cir Crst Expy Smt Trfy Cors Land Uns Jcts Ways Trl Way Trlr Aly Spg Pkwy Cmn Dr Grns Oval Cirs Pt Shls Vly Hts Clf Flt Mall Frds Cyn Lndg Mdws Rd Xrds Ter Prt Radl Grvs Rdgs Inlt Trak Byu Vlgs Ctr Ml Cts Arc Bnd Riv Flds Mtwy Msn Shrs Rue Crse Cres Anx Drs Sts Holw Vlg Prts Sta Fld Xrd Wall Tpke Ft Bg Knl Plz St Cswy Bgs Rnch Frks Ln Mtn Ctrs Orch Iss Brks Br Fls Trce Park Gdns Rpds Shl Lf Rpd Lcks Gln Pl Path Vis Lks Run Frg Brg Sqs Xing Pln Glns Blfs Plns Dl Clfs Ext Pass Gdn Brk Grn Mnr Cp Pne Spur Opas Upas Tunl Sq Lck Ests Shr Dm Mls Wl Mnrs Stra Frgs Frst Flts Ct Mtns Frd Nck Ramp Vlys Pts Bch Loop Byp Cmns Fry Walk Hbrs Dv Hvn Blf Grv Crk'.split(
    ' ',
  )
function readParcel(data, id) {
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  if (
    a.GPIN !== id ||
    a.CAMA_GPIN !== id ||
    !Number.isSafeInteger(a.OBJECTID) ||
    a.OBJECTID <= 0 ||
    typeof a.PID !== 'string' ||
    !/^[1-9]\d*$/.test(a.PID) ||
    a.ACCOUNT_STATUS !== 0
  )
    throw invalidSourceRecord;
  const number = String(a.HOUSE_NUMBER),
    name = clean(a.ST_NAME),
    type = clean(a.ST_TYPE),
    pre = clean(a.PRE_DIR),
    post = clean(a.SUF_DIR)
  const suffix = suffixes.find((s) => s.toUpperCase() === type)
  const street = [number, pre, name, type, post].filter(Boolean).join(' ')
  const full = clean(a.FULL_ADDRESS),
    city = clean(a.CITY).match(/^([A-Z][A-Z '-]+) VA$/)?.[1],
    zip = clean(a.ZIP_CODE)
  const marker = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/
  const inline = marker.exec(full)
  const unitOf = (v) => clean(v).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '')
  const units = [inline?.[1], unitOf(a.UNIT), unitOf(a.PARCEL_UNIT)].filter(
    Boolean,
  )
  const unit = units[0] || null
  if (
    !Number.isSafeInteger(a.ADDRESS_KEY) ||
    a.ADDRESS_KEY <= 0 ||
    !/^[1-9]\d{0,4}$/.test(number) ||
    number === '99999' ||
    !Number.isSafeInteger(a.HOUSE_NUMBER) ||
    number !== clean(a.PARCEL_STREET_NUMBER) ||
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    /\b(?:APT|STE|UNIT|SUITE|LOT|BLDG|TRLR)\b/.test(name) ||
    [pre, post].some((v) => v && !/^(?:[NS][WE]?|[WE])$/.test(v)) ||
    street !== full.replace(marker, '') ||
    [number, clean(a.PARCEL_STREET_DIRECTION), clean(a.PARCEL_STREET_NAME)]
      .filter(Boolean)
      .join(' ') !== street ||
    new Set(units).size > 1 ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
        /^(?:0+|APT|STE|UNIT|SUITE)$/.test(unit))) ||
    (!unit &&
      (/CONDO/.test(clean(a.USE_DESCRIPTION)) ||
        /^UN /.test(clean(a.SUBDIVISION_LOT)))) ||
    !city ||
    city.trim() !== city ||
    !/^23\d{3}(?:-\d{4})?$/.test(zip) ||
    [full, city, unit || ''].some((s) =>
      bad.test(s.replace(/[.\/]/g, ' ').replace(/\s+/g, ' ')),
    )
  )
    throw invalidSourceRecord;
  return {
    a,
    site: {
      street_number: number,
      street_name: name,
      street_suffix_type: suffix,
      street_pre_directional_text: pre || null,
      street_post_directional_text: post || null,
      unit_identifier: unit,
      city_name: city,
      county_name: 'Henrico',
      state_code: 'VA',
      country_code: 'US',
      postal_code: zip.slice(0, 5),
      plus_four_postal_code: zip.slice(6) || null,
      route_number: null,
    },
  }
}

async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [c, ...rest] = input.captures.captures,
    req = c?.request,
    q = req?.multiValueQueryString
  const id = q?.where?.[0]?.match(/^GPIN='([0-9-]+)'$/)?.[1]
  if (
    !valid(id) ||
    rest.length ||
    c.name !== 'parcel' ||
    c.path !== 'captures/parcel.json' ||
    c.type !== 'json' ||
    req.method !== 'GET' ||
    req.url !== url ||
    Object.keys(req).length !== 3 ||
    Object.keys(q).length !== Object.keys(query(id)).length ||
    Object.entries(query(id)).some(
      ([k, [v]]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
    ) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  const replay =
    url +
    '?' +
    Object.entries(query(id))
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27'))
      .join('&')
  if (input.captures.sourceUrl !== replay) throw invalidSourceRecord;
  const data = JSON.parse(await readCapture(c.name))
  const { a, site } = readParcel(data, id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const source = 'source_http_request'
  await writeJson(source, req)
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents.parcel,
  )
  async function emit(type, value, rel = type, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, source)
    if (rel) await link('property_has_' + rel, 'property', key)
    return key
  }
  const original_url = replay.replace(/\*/g, '%2A')
  const use = clean(a.USE_DESCRIPTION)
  const oneFamily = /\(1 FAM\)/.test(use)
  const prop = {
    parcel_identifier: a.GPIN,
    property_type: oneFamily
      ? 'SingleFamily'
      : use.includes('TOWNHOUSE')
        ? 'Townhouse'
        : use === 'CONDOMINIUM'
          ? 'Condominium'
          : use.startsWith('VACANT ')
            ? 'VacantLand'
            : 'LandParcel',
    property_legal_description_text:
      a.LEGAL_DESCRIPTION?.trim().replace(/\s+/g, ' ') || null,
  }
  if (a.RESIDENTIAL_COMMERCIAL === 'R') prop.property_usage_type = 'Residential'
  if (a.RESIDENTIAL_COMMERCIAL === 'C') prop.property_usage_type = 'Commercial'
  if (oneFamily) prop.number_of_units = 1
  if (a.NUMBER_UNITS_APARTMENT > 0) {
    if (oneFamily || !Number.isSafeInteger(a.NUMBER_UNITS_APARTMENT))
      throw Error('Conflicting apartment count')
    prop.number_of_units = a.NUMBER_UNITS_APARTMENT
  }
  const sub = clean(a.SUBDIVISION_NAME)
  if (sub && sub !== 'ACREAGE' && !bad.test(sub)) prop.subdivision = sub
  if (a.YEAR_BUILT) {
    if (
      !Number.isInteger(a.YEAR_BUILT) ||
      a.YEAR_BUILT < 1600 ||
      a.YEAR_BUILT > 2100
    )
      throw Error('Invalid construction year')
    prop.property_structure_built_year = a.YEAR_BUILT
    if (a.SQFT_FINISHED > 0) prop.build_status = 'Improved'
  }
  if (a.SQFT_FINISHED) {
    if (!Number.isSafeInteger(a.SQFT_FINISHED) || a.SQFT_FINISHED < 10)
      throw Error('Invalid finished area')
    if (a.RESIDENTIAL_COMMERCIAL === 'R')
      prop.livable_floor_area = String(a.SQFT_FINISHED)
  }
  await emit('property', prop, null)
  await emit('normalized_address', site, 'address')
  const part = (v, label) =>
    clean(v).startsWith(label + ' ') ? clean(v).slice(label.length + 1) : null
  await emit('location', {
    lot: part(a.SUBDIVISION_LOT, 'LT'),
    block: part(a.SUBDIVISION_BLOCK, 'BL'),
    section: part(a.SUBDIVISION_SECTION, 'SC'),
    range: null,
    township: null,
  })
  await emit('file', {
    name: 'Henrico County GIS Tax Parcels and CAMA Data ' + id + '.json',
    original_url,
  })
  await emit('parcel', { parcel_identifier: a.GPIN })
  const rings = data.features[0].geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    !Array.isArray(rings) ||
    !rings.length
  )
    throw invalidSourceRecord;
  for (const ring of rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      ring[0].join() !== ring.at(-1).join() ||
      ring.some(
        ([x, y]) =>
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x < -77.77 ||
          x > -77.12 ||
          y < 37.27 ||
          y > 37.75,
      )
    )
      throw invalidSourceRecord;
  }
  // The target cannot distinguish holes from separate parcels.
  if (rings.length === 1) {
    await emit(
      'geometry',
      {
        polygon: rings[0].map(([longitude, latitude]) => ({
          latitude,
          longitude,
        })),
      },
      null,
    )
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const acres = a.PARCEL_ACREAGE ?? a.ACREAGE
  if (
    a.PARCEL_ACREAGE != null &&
    a.ACREAGE != null &&
    a.PARCEL_ACREAGE !== a.ACREAGE
  )
    throw Error('Conflicting acreage')
  // Layer 0 is in Virginia South (EPSG:2284), hence native area is in
  // square feet. Prefer deed acreage to a GIS measurement when present.
  const sqft = acres > 0 ? Math.round(acres * 43560) : Math.round(a.Shape__Area)
  if (
    !Number.isSafeInteger(sqft) ||
    sqft < 1 ||
    (acres != null && (!Number.isFinite(acres) || acres < 0))
  )
    throw Error('Invalid lot area')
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
  lot.lot_size_acre = acres > 0 ? acres : sqft / 43560
  lot.lot_area_sqft = sqft
  lot.lot_type =
    lot.lot_size_acre > 0.25
      ? 'GreaterThanOneQuarterAcre'
      : 'LessThanOrEqualToOneQuarterAcre'
  await emit('lot', lot)
  const u = {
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
  const heat = clean(a.HEATING_TYPE_DESCRIPTION)
  if (heat === 'HEAT PUMP') u.heating_system_type = 'HeatPump'
  if (heat === 'RADIANT') u.heating_system_type = 'Radiant'
  if (heat === 'BASEBOARD') u.heating_system_type = 'Baseboard'
  // Forced air and "Yes" cooling do not identify a fuel or system type.
  const water = clean(a.WATER_SEWER_DESCRIPTION)
  if (water === 'SEPTIC/WELL') {
    u.water_source_type = 'Well'
    u.sewer_type = 'Septic'
  }
  if (water === 'SEWER/WATER') {
    u.water_source_type = 'Public'
    u.sewer_type = 'Public'
  }
  if (u.heating_system_type || u.water_source_type) await emit('utility', u)
  if (a.YEAR_BUILT || a.SQFT_FINISHED) {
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
    const stories = a.NUMBER_STORIES_RESIDENTIAL ?? a.NUMBER_STORIES_COMMERCIAL
    if (stories != null) {
      if (!Number.isFinite(stories) || stories < 0)
        throw Error('Invalid stories')
      if (stories > 0) structure.number_of_stories = stories
    }
    if (
      Number.isSafeInteger(a.NUMBER_PROPERTY_CARDS) &&
      a.NUMBER_PROPERTY_CARDS > 0
    )
      structure.number_of_buildings = a.NUMBER_PROPERTY_CARDS
    const style = [
      'Colonial',
      'Contemporary',
      'Victorian',
      'Ranch',
      'Tudor',
      'Craftsman',
      'Farmhouse',
    ].find((v) => v.toUpperCase() === clean(a.HOUSE_STYLE_DESCRIPTION))
    if (style) structure.architectural_style_type = style
    const wall = {
      'CEMENT FIBER': 'Fiber Cement Siding',
      BRICK: 'Brick',
      VINYL: 'Vinyl Siding',
      STUCCO: 'Stucco',
      'WOOD SIDING': 'Wood Siding',
    }
    if (Object.hasOwn(wall, clean(a.EXTERIOR_WALL_TYPE_DESCRIPTION)))
      structure.exterior_wall_material_primary =
        wall[clean(a.EXTERIOR_WALL_TYPE_DESCRIPTION)]
    const roof = ['Composition', 'Metal', 'Tile', 'Shingle'].find(
      (v) => v.toUpperCase() === clean(a.ROOF_MATERIAL_DESCRIPTION),
    )
    if (roof) structure.roof_material_type = roof
    const finished = a.SQFT_FINISHED_BASEMENT,
      basement = a.SQFT_BASEMENT
    if (
      [finished, basement].some(
        (v) => v != null && (!Number.isSafeInteger(v) || v < 0),
      ) ||
      (basement != null && finished > basement)
    )
      throw Error('Conflicting basement measurements')
    if (finished != null) structure.finished_basement_area = finished
    if (basement != null && finished != null)
      structure.unfinished_basement_area = basement - finished
    await emit('structure', structure)
    if (prop.livable_floor_area) {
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
        space_type: 'Living Area',
        space_type_index: '1',
        size_square_feet: a.SQFT_FINISHED,
        is_finished: true,
        is_exterior: false,
      })
      await emit('layout', layout)
      await link('layout_has_structure', 'layout', 'structure')
    }
  }
  // The publisher labels these two pairs as current and last year.
  const year = Number(a.TAX_YEAR)
  if (!/^(19|20)\d\d$/.test(a.TAX_YEAR)) throw Error('Missing assessment year')
  for (const period of ['CURRENT', 'PRIOR']) {
    const land = a['LAND_VALUE_' + period],
      building = a['IMPROVEMENTS_VALUE_' + period]
    if (land == null && building == null) {
      continue
    }
    if (
      [land, building].some(
        (v) => v != null && (!Number.isSafeInteger(v) || v < 0),
      )
    )
      throw Error('Invalid assessment value')
    const prior = period === 'PRIOR'
    if (
      prior &&
      !['LAND_VALUE_PRIOR', 'IMPROVEMENTS_VALUE_PRIOR'].every((name) =>
        data.fields.some((f) => f.name === name && /Last Yr\./.test(f.alias)),
      )
    )
      throw Error('Missing prior year labels')
    await emit(
      'tax',
      {
        tax_year: year - Number(prior),
        property_land_amount: land ?? null,
        property_building_amount: building ?? null,
        property_assessed_value_amount:
          land != null && building != null ? land + building : null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      'tax',
      prior ? 'tax_prior' : 'tax',
    )
  }
  if (a.LAST_SALE_DATE != null) {
    const time = a.LAST_SALE_DATE
    if (!Number.isSafeInteger(time) || time % 86400000 !== 0)
      throw Error('Invalid GIS sale timestamp')
    const date = new Date(time).toISOString().slice(0, 10)
    if (date <= '1900-01-01' || date === '1970-01-01' || date > '2100-01-01')
      throw invalidSourceRecord;
    // GPIN selects a site, not a deed. There is no parcel count or price
    // allocation on this layer. Keep the consideration in the embedded response.
    const key = await emit('sales_history', { ownership_transfer_date: date })

    const deed = {}
    for (const k of ['book', 'page']) {
      const value = clean(a['DEED_' + k.toUpperCase()])
      if (value && !/^0+$/.test(value)) deed[k] = value
    }
    if (Object.keys(deed).length) {
      await emit('deed', deed, null)
      await link('sales_history_has_deed', key, 'deed')
      await link('deed_has_file', 'deed', 'file')
    }
  } else if (a.LAST_SALE_PRICE > 0) throw Error('Missing transfer date')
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
