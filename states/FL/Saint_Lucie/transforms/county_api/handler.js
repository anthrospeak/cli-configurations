const tables = [
  'totalarea',
  'building',
  'sketchsubarea',
  'sfyi',
  'sale',
  'permit',
  'assessmentvalue',
  'exemption',
]
const optional = ['building', 'sketchsubarea', 'sfyi', 'sale', 'permit', 'assessmentvalue', 'exemption']
const api = 'https://api.paslc.gov/recordcarddata/api/re/'
function parcel(v) {
  const m = typeof v === 'string' && /^(\d{4})-?(\d{3})-?(\d{4})-?(\d{3})[-/]?(\d)$/.exec(v)
  if (!m || /^0+$/.test(m.slice(1).join(''))) throw Error('Expected a Saint Lucie parcel identifier')
  return m.slice(1).join('-')
}
function account(index, id) {
  if (
    index?.ParcelID !== id ||
    index.IsPersonalPropertyFlag !== false ||
    !Number.isSafeInteger(index.PropertyID) ||
    index.PropertyID <= 0 ||
    index.AccountNumber !== index.PropertyID ||
    !Number.isInteger(index.YearID) ||
    index.YearID < 1900
  )
    throw invalidSourceRecord;
  return String(index.PropertyID)
}
const clean = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : '')
function situs(card) {
  const line = clean(card.SiteAddress),
    city = clean(card.SiteCity)
  const m =
    /^([1-9]\d*[A-Z]?) (?:(NE|NW|SE|SW|N|S|E|W) )?([A-Z0-9 '\-]+?) (RD|ST|TER|AVE|AV|CT|BLVD|DR|PL|WAY|LN|CIR|PKWY|TRL|HWY|SQ|LOOP|RUN|TRCE|CV|PATH|PT|PLZ|XING|WALK|BND|VW|LNDG|VIS|ISLE|KY|PASS)(?: (NE|NW|SE|SW|N|S|E|W))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    !/^[A-Z][A-Z '\-]+$/.test(city) ||
    /\b(?:UNIT|STE|SUITE|APT|PO BOX|LOT|BLDG)\b/.test(m[3]) ||
    /\b(?:UNKNOWN|NONE|NULL|NA|UNASSIGNED|UNAVAILABLE|NOT AVAILABLE|NO ADDRESS|NO SITUS|VACANT|PENDING|TBD|WITHHELD|REDACTED|EXEMPT|CONFIDENTIAL|TEST|UNNAMED)\b/.test(
      line + ' ' + city,
    ) ||
    (m[6] && /^[-0]+$/.test(m[6])) ||
    clean(card.SiteAddress2)
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  // Zip, City, State and Street1 on the card belong to the mailing address.
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: city,
    county_name: 'St. Lucie',
    state_code: 'FL',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  }
}
function check(rows, index) {
  const c = rows.baserecordcard?.[0]
  if (rows.baserecordcard?.length !== 1 || c.ParcelID !== index.ParcelID)
    throw invalidSourceRecord;
  for (const [key, values] of Object.entries(rows)) {
    const ids = new Set()
    if (!Array.isArray(values) || !values.length) throw Error('Missing ' + key)
    for (const r of values) {
      if (
        r.PropertyID !== index.PropertyID ||
        !Number.isInteger(r.YearID) ||
        r.YearID < 1800 ||
        r.YearID > index.YearID ||
        (!['assessmentvalue', 'exemption'].includes(key) && r.YearID !== index.YearID) ||
        !Number.isSafeInteger(r.RowID) ||
        ids.has(r.RowID)
      )
        throw Error('Wrong account, year or repeated row in ' + key)
      ids.add(r.RowID)
    }
  }
  return situs(c)
}

function date(v) {
  if (
    !/^\d{4}-\d\d-\d\dT00:00:00$/.test(v) ||
    new Date(v + 'Z').toISOString().slice(0, 10) !== v.slice(0, 10)
  )
    throw invalidSourceRecord;
  return v.slice(0, 10)
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const req = {},
    rows = {}
  const index = JSON.parse(await readCapture('propertyindex'))
  const id = parcel(index.ParcelID),
    key = account(index, id)
  for (const capture of input.captures.captures) {
    const { request: r, name } = capture
    if (
      !['propertyindex', 'baserecordcard', ...tables].includes(name) ||
      req[name] ||
      r.method !== 'GET' ||
      r.url !== api + name + '/' + (name === 'propertyindex' ? id.replace(/-/g, '') : key) ||
      Object.keys(r.multiValueQueryString || {}).length
    )
      throw invalidSourceRecord;
    req[name] = r
    if (name !== 'propertyindex') rows[name] = JSON.parse(await readCapture(name))
  }
  if (!req.propertyindex || tables.some((t) => !optional.includes(t) && !rows[t]))
    throw invalidSourceRecord;
  const site = check(rows, index),
    card = rows.baserecordcard[0]
  if (
    /\b(?:UNK|UNDETERMINED|UNDEFINED|NOT ASSIGNED|NO SITE|NO STREET|NOT PROVIDED|NOT APPLICABLE|UNINCORPORATED|MULTIPLE|RESTRICTED)\b/.test(
      site.street_name + ' ' + site.city_name + ' ' + (site.unit_identifier || ''),
    ) ||
    /\b(?:ST|AVE|DR|RD|CT|BLVD|LN|TER) \d+\b/.test(site.street_name)
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_to_' + to, type, from, to })
  const source = (k) => 'source_http_request_' + k
  for (const [k, r] of Object.entries(req)) {
    await writeJson(source(k), r)
    await link('source_http_request_has_source_document', source(k), input.capture_documents[k])
  }
  async function emit(name, values, ...keys) {
    await writeJson(name, values)
    for (const k of keys)
      await link(name.replace(/_\d+$/, '') + '_has_source_http_request', name, source(k))
  }
  const base = 'baserecordcard'
  const single = card.LUC === '0100'
  const property = {
    parcel_identifier: id,
    property_type: single ? 'SingleFamily' : 'LandParcel',
    property_usage_type: single ? 'Residential' : undefined,
    property_legal_description_text: card.LegalDescription?.trim() || null,
    zoning: card.Zoning?.trim() || undefined,
  }
  const buildings = rows.building || [],
    area = rows.totalarea[0]
  if (
    rows.totalarea.length !== 1 ||
    area.TotalArea < area.TotalFinishedArea ||
    buildings.length !== new Set(buildings.map((b) => b.BuildingID)).size ||
    buildings.reduce((total, b) => total + b.GrossArea, 0) !== area.TotalArea ||
    buildings.reduce((total, b) => total + b.FinishedArea, 0) !== area.TotalFinishedArea ||
    (rows.sketchsubarea || []).some((a) => !buildings.some((b) => b.BuildingID === a.BuildingID))
  )
    throw invalidSourceRecord;
  const refs = [base, 'propertyindex', 'totalarea']
  if (buildings.length) {
    refs.push('building')
    property.total_area = String(area.TotalArea)
    if (
      buildings.every(
        (b) => b.ResidentialUnits >= 0 && Number.isInteger(b.ResidentialUnits) && !b.CommercialUnits,
      ) &&
      buildings.some((b) => b.ResidentialUnits)
    )
      property.number_of_units = buildings.reduce((n, b) => n + b.ResidentialUnits, 0)
    if (buildings.every((b) => /^MULTI FAMILY /.test(b.ExtTypeDescription))) {
      property.property_type = 'MultipleFamily'
      property.property_usage_type = 'Residential'
    }
    if (buildings.length === 1) {
      const b = buildings[0]
      if (b.YearBlt > 1700 && b.YearBlt <= card.YearID) {
        property.property_structure_built_year = b.YearBlt
        if (b.FinishedArea > 0) property.build_status = 'Improved'
      }
      if (b.EffYearBlt > 1700 && b.EffYearBlt <= card.YearID)
        property.property_effective_built_year = b.EffYearBlt
      if (b.PercentAirConditioned === 100 && b.FinishedArea > 0)
        property.area_under_air = String(b.FinishedArea)
    }
  }
  await emit('property', property, ...refs)
  const legal = clean(card.LegalDescription)
  const parts = /^(\d{1,2})\/(\d+[NS])\/(\d+[EW])$/.exec(card.SecTnRng)
  const block = legal.match(/\b(?:BLK|BLOCK) ([A-Z0-9-]+)\b/)?.[1]
  const lot =
    legal.match(/\bLOTS?\b/g)?.length !== 1 || /\b(?:FT|FEET|PART|PORTION) OF LOT\b/.test(legal)
      ? undefined
      : legal.match(/\bLOT ([A-Z0-9-]+)\b(?! (?:AND|THRU|TO)\b)/)?.[1]
  if (parts || block || lot) {
    await emit(
      'location',
      {
        section: parts?.[1] || null,
        township: parts?.[2] || null,
        range: parts?.[3] || null,
        block: block || null,
        lot: lot || null,
      },
      base,
    )
    await link('property_has_location', 'property', 'location')
  }
  await emit('normalized_address', site, base)
  await link('property_has_address', 'property', 'normalized_address')
  async function file(table, label) {
    await emit(
      'file',
      { name: 'Saint Lucie Property Appraiser ' + label + ' ' + id, original_url: req[table].url },
      table,
    )
    await link('property_has_file', 'property', 'file')
  }

  await emit('parcel', { parcel_identifier: id }, 'propertyindex', base)
  await link('property_has_parcel', 'property', 'parcel')
  await file(base, 'property record card')
  const empty = (fields) => Object.fromEntries(fields.split(' ').map((k) => [k, null]))
  const parcelLot = empty(
    'lot_type lot_length_feet lot_width_feet lot_area_sqft landscaping_features view fencing_type fence_height fence_length driveway_material driveway_condition lot_condition_issues',
  )
  if (area.TotalSF > 0 && Number.isInteger(area.TotalSF)) {
    parcelLot.lot_area_sqft = area.TotalSF
    parcelLot.lot_type =
      area.TotalSF > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
  }
  if (area.TotalAcres > 0) parcelLot.lot_size_acre = area.TotalAcres
  const fences = (rows.sfyi || []).filter((r) => /FEN|CHAINLINK/i.test(r.OutbuildingDescription))
  if (fences.length === 1) {
    const desc = clean(fences[0].OutbuildingDescription)
    parcelLot.fencing_type = desc.includes('VINYL')
      ? 'Vinyl'
      : desc.includes('CHAINLINK')
        ? 'ChainLink'
        : desc.includes('WOOD')
          ? 'Wood'
          : null
    const height = desc.match(/(10|12|[34568])'$/)
    if (height) parcelLot.fence_height = height[1] + 'ft'
  }
  if (parcelLot.lot_area_sqft || parcelLot.lot_size_acre || parcelLot.fencing_type) {
    await emit('lot', parcelLot, 'totalarea', ...(fences.length ? ['sfyi'] : []))
    await link('property_has_lot', 'property', 'lot')
  }
  let indexLayout = 0
  for (const [i, b] of buildings.entries()) {
    const sketch = (rows.sketchsubarea || []).filter((a) => a.BuildingID === b.BuildingID)
    if (
      sketch.length &&
      (sketch.reduce((s, a) => s + a.Area, 0) !== b.GrossArea ||
        sketch.reduce((s, a) => s + a.FinishedArea, 0) !== b.FinishedArea)
    )
      throw invalidSourceRecord;
    const structure = empty(
      'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
    )
    const stories = /^(\d+(?:\.\d+)?) Story$/.exec(b.StoryHeightDescription)
    if (stories) structure.number_of_stories = Number(stories[1])
    if (!rows.sfyi?.some((r) => /UTILITY|SHED|BARN/i.test(r.OutbuildingDescription)))
      structure.number_of_buildings = buildings.length
    const roof = { HP: 'Hip', GA: 'Gable' }[b.RoofStruct]
    if (roof && clean(b.RoofStructDescription) && roof !== b.RoofStructDescription)
      throw Error('Conflicting roof design')
    structure.roof_design_type = roof || { Hip: 'Hip', Gable: 'Gable' }[b.RoofStructDescription] || null
    structure.roof_material_type =
      { 'Dim Shingle': 'Shingle', Metal: 'Metal' }[b.RoofCoverDescription] || null
    if (b.RoofCoverDescription === 'Tar & Gravel') structure.roof_covering_material = 'Built-Up Roof'
    structure.flooring_material_primary =
      { 'Tile-Ceramic': 'Ceramic Tile', Carpet: 'Carpet', Terrazo: 'Terrazzo' }[
        b.PrimaryFloorsDescription
      ] || null
    structure.exterior_wall_material_primary =
      { 'CB Stucco': 'Stucco', 'Frm Stucco': 'Stucco', 'Conc Block': 'Concrete Block' }[
        b.PrimeWallDescription
      ] || null
    structure.primary_framing_material =
      { 'CB Stucco': 'Concrete Block', 'Conc Block': 'Concrete Block' }[b.PrimeWallDescription] || null
    structure.interior_wall_surface_material_primary =
      { 'Plaster Finish': 'Plaster', 'Plaster Masonry': 'Plaster', Drywall: 'Drywall' }[
        b.PrimeIntWallDescription
      ] || null
    const sk = 'structure_' + (i + 1)
    const ground = sketch.filter((a) => a.SubArea === 'BAS')
    if (ground.length === 1) structure.finished_base_area = ground[0].FinishedArea
    const upper = sketch.filter((a) => a.SubAreaDescription.startsWith('ONE FULL STORY OVER BASE'))
    if (upper.length === 1) structure.finished_upper_story_area = upper[0].FinishedArea
    await emit(sk, structure, 'building', ...(sketch.length ? ['sketchsubarea'] : []))
    if (buildings.length === 1) await link('property_has_structure', 'property', sk)
    const util = empty(
      'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
    )
    if (b.HeatFuelDescription === 'Electric') {
      util.heating_fuel_type = 'Electric'
      util.heating_system_type = 'Electric'
    }
    const uk = 'utility_' + (i + 1)
    if (util.heating_system_type) {
      await emit(uk, util, 'building')
      if (buildings.length === 1) await link('property_has_utility', 'property', uk)
    }
    // Report only spaces whose finish state the sketch quantifies.
    for (const a of sketch) {
      const desc = a.SubAreaDescription
      const space = [
        [/^BASE AREA$/, 'Living Area'],
        [/^ONE FULL STORY OVER BASE/, 'Second Floor'],
        [/^Garage Attached/, 'Attached Garage'],
        [/^Carport Attached/, 'Attached Carport'],
        [/^(Open Porch|Aluminium Porch \(Open\))/, 'Open Porch'],
        [/^Screen Porch/, 'Screened Porch'],
        [/^Patio /, 'Patio'],
      ].find(([pattern]) => pattern.test(desc))?.[1]
      if (
        (space === 'Living Area' &&
          (property.property_usage_type !== 'Residential' || !a.FinishedArea)) ||
        !space ||
        !a.Area ||
        ![0, a.Area].includes(a.FinishedArea)
      )
        continue
      const layout = empty(
        'space_type space_type_index flooring_material_type size_square_feet has_windows window_design_type window_material_type window_treatment_type is_finished furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues is_exterior pool_condition pool_surface_type pool_water_quality',
      )
      layout.space_type = space
      layout.space_type_index = String(++indexLayout)
      layout.size_square_feet = a.Area
      layout.is_finished = a.FinishedArea === a.Area
      layout.is_exterior = /Porch|Carport|Patio/.test(space)
      layout.building_number = b.BuildingSequence
      if (layout.is_finished && ['Living Area', 'Second Floor'].includes(space)) {
        if (b.PercentAirConditioned === 100) layout.area_under_air_sq_ft = a.Area
        if (b.PercentHeated === 100) layout.heated_area_sq_ft = a.Area
      }
      const name = 'layout_' + indexLayout
      await emit(name, layout, 'sketchsubarea', 'building')
      await link('property_has_layout', 'property', name)
      await link('layout_has_structure', name, sk)
      if (util.heating_system_type && layout.heated_area_sq_ft)
        await link('layout_has_utility', name, uk)
    }
  }
  for (const [i, r] of (rows.permit || []).entries()) {
    const name = 'property_improvement_' + (i + 1)
    const desc = clean(r.PermitDescription)
    const issued = date(r.PermitDate)
    const closed = r.ClosedDate && !r.ClosedDate.startsWith('1901-01-01') ? date(r.ClosedDate) : null
    if (
      !clean(r.PermitNumber) ||
      (closed && closed < issued) ||
      +issued.slice(0, 4) > card.YearID ||
      +issued.slice(0, 4) < 1900
    )
      throw Error('Invalid permit history')
    const type = {
      'RESIDENTIAL NEW CONSTRUCTION': 'ResidentialConstruction',
      ROOF: 'Roofing',
      'RE ROOF PERMIT': 'Roofing',
      FENCE: 'Fencing',
      ELECTRIC: 'Electrical',
      PLUMBING: 'Plumbing',
      'AIR CONDITIONING ONLY': 'MechanicalHVAC',
      'ADDITIONS TO EXISTING CONSTRUCTION': 'BuildingAddition',
      'WINDOW REPLACEMENT': 'ExteriorOpeningsAndFinishes',
      'ALTERATIONS/REMODELING': 'GeneralBuilding',
      SHED: 'GeneralBuilding',
    }
    const action = {
      'RESIDENTIAL NEW CONSTRUCTION': 'New',
      'ADDITIONS TO EXISTING CONSTRUCTION': 'Addition',
      'WINDOW REPLACEMENT': 'Replacement',
      REPAIRS: 'Repair',
      'ALTERATIONS/REMODELING': 'Alteration',
    }
    await emit(
      name,
      {
        permit_number: r.PermitNumber,
        permit_issue_date: issued,
        permit_close_date: closed,
        fee: r.Fee > 0 ? r.Fee : undefined,
        improvement_type: type[desc] || null,
        improvement_action: action[desc] || null,
        improvement_status: null,
        completion_date: null,
        contractor_type: null,
      },
      'permit',
    )
    await link('property_has_property_improvement', 'property', name)
  }
  // The owner block is distinct from the historical Grantor field. Its separate
  // mailing destination never contributes a component to the property address.
  let mailing
  if (
    !clean(card.Street2) &&
    /^[A-Z]{2}$/.test(card.State) &&
    /^\d{5}(-\d{4})?$/.test(card.Zip) &&
    !/^(00000|99999)/.test(card.Zip) &&
    (!card.Country || clean(card.Country) === 'UNITED STATES')
  ) {
    const addr = clean(card.Street1).match(
      /^([1-9]\d*[A-Z]?) (?:(NE|NW|SE|SW|N|S|E|W) )?([A-Z0-9 '\-]+?) (RD|ST|TER|AVE|CT|BLVD|DR|PL|WAY|LN|CIR|PKWY|TRL|HWY)(?: (?:APT |STE |UNIT |# ?)?([A-Z0-9-]*\d[A-Z0-9-]*))?$/,
    )
    const city = clean(card.City)
    if (
      addr &&
      /^[A-Z][A-Z '\-]+$/.test(city) &&
      !/\b(UNKNOWN|NONE|NULL|NA|TBD|REDACTED|EXEMPT|UNASSIGNED|UNAVAILABLE|CONFIDENTIAL|VACANT)\b/.test(
        addr[3] + ' ' + city,
      )
    ) {
      mailing = {
        street_number: addr[1],
        street_pre_directional_text: addr[2] || null,
        street_name: addr[3],
        street_suffix_type: addr[4][0] + addr[4].slice(1).toLowerCase(),
        street_post_directional_text: null,
        unit_identifier: addr[5] || null,
        city_name: city,
        state_code: card.State,
        country_code: 'US',
        postal_code: card.Zip.slice(0, 5),
        plus_four_postal_code:
          card.Zip.slice(6) && card.Zip.slice(6) !== '0000' ? card.Zip.slice(6) : null,
        route_number: null,
      }
    }
  }
  let wroteMail = false
  for (const i of [1, 2, 3]) {
    const owner = card['Owner' + i]?.trim()
    if (
      !owner ||
      /\b(?:ESTATE|AND|OR|TRUST|TR|EXEMPT|REDACTED|UNKNOWN|CONFIDENTIAL|ET AL|NONE|NULL)\b/i.test(owner)
    )
      continue
    const company = /\b(?:LLC|INC|CORP|LTD|LP)\.?$/i.test(owner)
    const person = /^([A-Z][a-z]+) (?:([A-Z]) )?([A-Z][a-z]+)(?: (II|III|IV|Jr\.|Sr\.))?$/.exec(owner)
    if (!person && !company) continue
    const kind = company ? 'company' : 'person',
      name = kind + '_' + i
    await emit(
      name,
      company
        ? { name: owner, sunbiz_document_number: null }
        : {
            first_name: person[1],
            last_name: person[3],
            middle_name: person[2] || null,
            suffix_name: person[4] || null,
            prefix_name: null,
            birth_date: null,
            us_citizenship_status: null,
            veteran_status: null,
          },
      base,
    )
    await link(kind + '_has_property', name, 'property')
    if (mailing) {
      if (!wroteMail) {
        await emit('normalized_address_2', mailing, base)
        wroteMail = true
      }
      await link(kind + '_has_mailing_address', name, 'normalized_address_2')
    }
  }
  const sold = new Set()
  const sales = [...(rows.sale || [])]
    .filter(
      (r) =>
        !(
          r.SaleDate === '1900-01-01T00:00:00' &&
          r.SalePrice === 0 &&
          !clean(r.DeedType) &&
          !r.Book &&
          !r.Page &&
          !clean(r.Grantor) &&
          !clean(r.NALCode)
        ),
    )
    .sort((a, b) => a.SeqNumber - b.SeqNumber)
  for (const [i, r] of sales.entries()) {
    const item = 'sales_history_' + (i + 1),
      when = date(r.SaleDate)
    if (
      sold.has(r.SeqNumber) ||
      !Number.isInteger(r.SeqNumber) ||
      !Number.isFinite(r.SalePrice) ||
      r.SalePrice < 0 ||
      +when.slice(0, 4) > card.YearID ||
      (i && sales[i - 1].SaleDate < r.SaleDate)
    )
      throw invalidSourceRecord;
    sold.add(r.SeqNumber)
    await emit(
      item,
      {
        ownership_transfer_date: when,
        purchase_price_amount:
          r.SalePrice > 0 && !/2 \+ IDs/i.test(r.NALCodeDescription) ? r.SalePrice : undefined,
      },
      'sale',
    )

    await link('property_has_sales_history', 'property', item)
    const deed = 'deed_' + (i + 1)
    const type = {
      WD: 'Warranty Deed',
      'DEED-WD': 'Warranty Deed',
      SPWD: 'Special Warranty Deed',
      QC: 'Quitclaim Deed',
    }[r.DeedType]
    if (r.Book || r.Page || type) {
      await emit(deed, { book: r.Book || undefined, page: r.Page || undefined, deed_type: type }, 'sale')
      await link('sales_history_has_deed', item, deed)
    }
    if (/\b(?:LLC|INC|CORP|NA)\.?$/i.test(r.Grantor)) {
      const co = 'company_' + (i + 4)
      await emit(co, { name: r.Grantor, sunbiz_document_number: null }, 'sale')
      await link('sales_history_has_company', item, co)
    }
  }
  const years = new Map()
  for (const r of rows.assessmentvalue || []) {
    const tax = 'tax_' + r.YearID
    if (years.has(r.YearID)) throw invalidSourceRecord;
    years.set(r.YearID, r)
    const data = {
      tax_year: r.YearID,
      property_building_amount: r.TotalAppraisedBuildingValue,
      property_land_amount: r.TotalAppraisedLandValue,
      property_market_value_amount: r.TotalAppraisedValue,
      property_assessed_value_amount: r.TotalAssessedValue,
      property_exemption_amount: r.TotalValueExemption,
      property_taxable_value_amount: r.TotalTaxableValue,
    }
    if (
      !Object.values(data).every((n) => Number.isFinite(n) && n >= 0) ||
      r.TotalAssessedValue - r.TotalValueExemption !== r.TotalTaxableValue ||
      r.TotalAppraisedLandValue + r.TotalAppraisedBuildingValue + r.TotalAppraisedSFYIValue !==
        r.TotalAppraisedValue
    )
      throw Error('Incomplete or conflicting assessment totals')
    await emit(
      tax,
      { ...data, monthly_tax_amount: null, period_start_date: null, period_end_date: null },
      'assessmentvalue',
    )
    await link('property_has_tax', 'property', tax)
  }
  const exempt = new Map()
  for (const [i, r] of (rows.exemption || []).entries()) {
    const k = 'tax_exemption_' + (i + 1)
    if (!years.has(r.YearID) || !Number.isFinite(r.Amount) || r.Amount < 0)
      throw invalidSourceRecord;
    const type = { '0500': 'Homestead', '0550': 'Add. Homestead' }[r.ExemptionCode]
    await emit(
      k,
      { tax_year: r.YearID, exemption_value: r.Amount, exemption_type: type || null },
      'exemption',
    )

    exempt.set(r.YearID, (exempt.get(r.YearID) || 0) + r.Amount)
  }
  for (const [year, total] of exempt)
    if (total !== years.get(year).TotalValueExemption) throw invalidSourceRecord;
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


async function transformReport(context) {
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

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('c')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
