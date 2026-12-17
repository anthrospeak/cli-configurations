const tidy = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (value) => tidy(value).toUpperCase()
const parcelKey = (value) => tidy(value).replace(/[ .-]/g, '')
function street(value) {
  const tokens = upper(value).replace(/\./g, '').split(' ')
  const street_number = tokens.shift()
  const direction = /^(N|S|E|W|NE|SE|NW|SW)$/
  const post = direction.test(tokens.at(-1)) ? tokens.pop() : null
  const pre = direction.test(tokens[0]) && tokens.length > 2 ? tokens.shift() : null
  const names = {
    AVENUE: 'AVE',
    CIRCLE: 'CIR',
    COURT: 'CT',
    DRIVE: 'DR',
    STREET: 'ST',
    LANE: 'LN',
    ROAD: 'RD',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    TRAIL: 'TRL',
    HIGHWAY: 'HWY',
    TERRACE: 'TER',
  }
  let suffix = names[tokens.at(-1)] || tokens.at(-1)
  if (
    tokens.length > 1 &&
    /^(AVE|CIR|CT|DR|ST|LN|RD|BLVD|PL|PKWY|TRL|HWY|TER|WAY|TRCE|PT|CV|LOOP|PASS|PATH|RDG|RUN|GLN|SQ|BND|GRV|XING)$/.test(
      suffix,
    )
  )
    tokens.pop()
  else suffix = null
  if (
    !/^[1-9]\d*[A-Z]?$/.test(street_number) ||
    !tokens.length ||
    /#|\b(APT|STE|SUITE|UNIT|BLDG)\b/i.test(value)
  )
    throw Error('Missing street or ambiguous unit')
  return {
    street_number,
    street_name: tokens.join(' '),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
  }
}
function sameStreet(value, address) {
  return Object.entries(street(value)).every(([k, v]) => address[k] === v)
}
async function context({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = (name) => captures.find((c) => c.name === name)?.request
  const read = async (name) => JSON.parse(await readCapture(name))
  const gis = await read('gis')
  const row = gis.features?.[0]?.attributes
  const id = row?.PARCELID
  if (
    typeof id !== 'string' ||
    !/^\d{16}$/.test(id) ||
    gis.features.length !== 1 ||
    gis.exceededTransferLimit ||
    parcelKey(row.ParcelNo) !== id ||
    req('gis')?.url !==
      'https://jccgis.jccal.org/server/rest/services/BOE/JCParcelsWMS/MapServer/0/query' ||
    req('gis').multiValueQueryString.where.join() !== "PARCELID='" + id + "'" ||
    (input.parcel && input.parcel.parcel_identifier !== id)
  )
    throw Error('BOE parcel mismatch')
  const address = {
    ...street(row.ADDRAPT_PS),
    unit_identifier: null,
    city_name: upper(row.Property_City),
    state_code: 'AL',
    postal_code: tidy(row.ZIP),
    plus_four_postal_code: null,
    county_name: 'Jefferson',
    country_code: 'US',
    route_number: null,
  }
  if (
    tidy(row.APARTMENT) ||
    upper(row.Property_State) !== 'AL' ||
    !address.city_name ||
    !/^\d{5}$/.test(address.postal_code) ||
    (tidy(row.ADDR_APR) && !sameStreet(row.ADDR_APR, address))
  )
    throw Error('Conflicting Jefferson situs')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(source(name), request)
    if (input.capture_documents?.[name])
      await link(
        'source_http_request_has_source_document',
        source(name),
        input.capture_documents[name],
      )
  }
  async function emit(type, name, fields, ...sources) {
    await writeJson(name, fields)
    for (const n of sources) await link(type + '_has_source_http_request', name, source(n))
  }
  await emit('normalized_address', 'normalized_address', address, 'gis')
  return { read, req, emit, link, row, id, address, captures }
}

async function assessment(ctx) {
  const base = await context(ctx)
  const { emit, link, row, req, read, id, address } = base
  async function rows(name, method, year, building) {
    const request = req(name),
      body = request?.json
    const records = await read(name)
    if (
      request?.url !== 'https://jeffersonexpress.capturecama.com/Get' + method ||
      parcelKey(body?.parcelno) !== id ||
      (year != null && body.recordyear !== year) ||
      (building && body.bldgid !== building.Id) ||
      !Array.isArray(records) ||
      records.some(
        (r) =>
          (name !== 'years' && parcelKey(r.ParcelNo ?? r.ParcelNum) !== id) ||
          (year != null && r.RecordYear !== year) ||
          (building &&
            (r.BldgNo !== building.BldgNo ||
              (r.BuildingId ?? r.BldgId ?? building.Id) !== building.Id)),
      )
    )
      throw Error('Conflicting ' + name + ' evidence')
    return records
  }
  const years = await rows('years', 'ParcelSpecificSearchYears')
  const year = Math.max(...years.map((r) => r.RecordYear))
  const cards = await rows('current', 'ParcelDetail', year),
    current = cards[0]
  const city = upper(current?.PropCity).replace(/^BHAM$/, 'BIRMINGHAM')
  if (
    cards.length !== 1 ||
    !sameStreet(current.PropAddr1, address) ||
    tidy(current.PropAddr2) ||
    (city && city !== address.city_name) ||
    (tidy(current.PropZip) && tidy(current.PropZip).slice(0, 5) !== address.postal_code) ||
    (tidy(current.PropState) && upper(current.PropState) !== 'AL')
  )
    throw Error('CAPture situs mismatch')
  async function property(extra = {}, ...sources) {
    await emit(
      'property',
      'property',
      {
        parcel_identifier: id,
        property_type: 'LandParcel',
        property_legal_description_text: tidy(row.Legal_Desc) || tidy(current.MetesBounds) || null,
        subdivision: tidy(row.SUBDIV_NAME) || undefined,
        ...extra,
      },
      'gis',
      'current',
      ...sources,
    )
    await link('property_has_address', 'property', 'normalized_address')
    const field = (value) => (tidy(value) && tidy(value) !== '0' ? tidy(value) : null)
    const lot =
      /\bLOTS\s+([\dA-Z]+\s*&\s*[\dA-Z]+)/i.exec(row.Legal_Desc)?.[1] || field(current.Lot1)
    await emit(
      'location',
      'location',
      {
        lot,
        block: field(current.Block1) || /\bBLK (\w+)/.exec(row.Legal_Desc)?.[1] || null,
        section: field(current.Sec1),
        township: field(current.Township1),
        range: field(current.Range1),
      },
      'current',
      'gis',
    )
    await link('property_has_location', 'property', 'location')
  }
  return { ...base, rows, year, years, current, property }
}

function party(value, lastFirst = false) {
  const name = tidy(value)
  if (/\b(LLC|INC|CORP|LTD|LP|COMPANY|BANK|CO LP|CORPORATION|PARTNERSHIP)\b/i.test(name))
    return ['company', { name, sunbiz_document_number: null }]
  const parts = upper(value).replace(/[.,]/g, '').split(' ')
  const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[parts.at(-1)]
  if (suffix) parts.pop()
  if (
    parts.length < 2 ||
    parts.length > 4 ||
    parts.some((p) => !/^[A-Z]+(?:['-][A-Z]+)*$/.test(p) || /^(AND|ET|AL|TRUST|ESTATE)$/.test(p))
  )
    return null
  const title = (s) => s.toLowerCase().replace(/(^|['-])[a-z]/g, (c) => c.toUpperCase())
  const last = lastFirst ? parts.shift() : parts.pop()
  const person = {
    birth_date: null,
    first_name: null,
    last_name: null,
    middle_name: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
  person.first_name = title(parts.shift())
  person.middle_name = parts.map(title).join(' ') || null
  person.last_name = title(last)
  person.suffix_name = suffix || null
  return ['person', person]
}

async function transfers(c, onDeed) {
  const deeds = await c.rows('deeds', 'DeedDetail')
  deeds.sort((a, b) => b.SaleDate.localeCompare(a.SaleDate))
  for (const [i, d] of deeds.entries()) {
    const date = d.SaleDate.slice(0, 10)
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || new Date(date).toISOString().slice(0, 10) !== date)
      throw Error('Invalid transfer date')
    const sale = 'sales_history_' + i
    await c.emit(
      'sales_history',
      sale,
      {
        ownership_transfer_date: date,
        purchase_price_amount: d.SalePrice > 0 ? d.SalePrice : undefined,
      },
      'deeds',
    )
    await c.link('property_has_sales_history', 'property', sale)
    const instrument = tidy(d.InstrNum).replace(/^0+$/, '')
    const file = 'file_record_' + i
    if (
      instrument &&
      d.DeedUrl?.startsWith('https://landmarkweb.jccal.org/LandmarkWeb/search/index?')
    ) {
      await c.emit(
        'file',
        file,
        { name: 'Jefferson County recorded instrument ' + instrument, original_url: d.DeedUrl },
        'deeds',
      )
    }
    await onDeed(
      d,
      i,
      sale,
      instrument,
      instrument && d.DeedUrl?.startsWith('https://landmarkweb.jccal.org/LandmarkWeb/search/index?')
        ? file
        : null,
    )
  }
}

const positive = (n) => (Number.isFinite(n) && n > 0 ? n : null)
const residential = (b) =>
  /^(SINGLE FAMILY|GARDEN HOME|DUPLEX|TOWNHOUSE|APARTMENT)$/.test(upper(b.BldgTypeDesc))
function propertyDetails(buildings) {
  if (buildings.length !== 1) return {}
  const b = buildings[0],
    duplex = upper(b.BldgTypeDesc) === 'DUPLEX'
  return {
    build_status: positive(b.YrBuilt) ? 'Improved' : undefined,
    property_usage_type: residential(b) ? 'Residential' : undefined,
    property_structure_built_year: positive(b.YrBuilt) || undefined,
    structure_form: duplex ? 'Duplex' : undefined,
    number_of_units: duplex
      ? 2
      : upper(b.BldgTypeDesc) === 'SINGLE FAMILY'
        ? 1
        : positive(b.NumApts) || undefined,
  }
}
async function details(c) {
  const buildings = await c.rows('buildings', 'BldgDetail', c.year)
  const misc = await c.rows('misc', 'MiscImpDetail', c.year)
  if (misc.some((m) => !buildings.some((b) => m.BldgId === b.Id && m.BldgNo === b.BldgNo)))
    throw Error('Unmatched accessory improvement')
  await c.emit('parcel', 'parcel', { parcel_identifier: c.id }, 'gis')
  const extra = propertyDetails(buildings)
  await c.property(extra, 'buildings')
  await c.link('property_has_parcel', 'property', 'parcel')
  for (const [i, b] of buildings.entries()) {
    const num = b.BldgNo,
      app = 'appendage-' + num,
      units = 'constunits-' + num,
      ext = 'extfeature-' + num
    const parts = await c.rows(app, 'AppendageDetail', c.year, b)
    const materials = await c.rows(units, 'ConstUnitsDetail', c.year, b)
    const features = await c.rows(ext, 'ExtFeatureDetail', c.year, b)
    const main = 'property_improvement_' + i
    async function improvement(key, type, action, source) {
      await c.emit(
        'property_improvement',
        key,
        {
          improvement_type: type,
          improvement_action: action,
          improvement_status: null,
          contractor_type: null,
          completion_date: null,
        },
        source,
      )
      await c.link('property_has_property_improvement', 'property', key)
    }
    if (!positive(b.YrBuilt) || !positive(b.TotalArea))
      throw Error('Missing construction year or area')
    const construction = residential(b) ? 'ResidentialConstruction' : 'GeneralBuilding'
    await improvement(main, construction, 'New', 'buildings')
    if (b.YrRemodeled > 0) {
      const remodel = main + '_remodel'
      await improvement(remodel, construction, 'Alteration', 'buildings')
    }
    const index = {}
    const building = 'layout_building_' + i
    async function space(type, key, data, source) {
      index[type] = (index[type] || 0) + 1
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
      Object.assign(
        layout,
        {
          is_exterior: type === 'Carport',
          is_finished: type !== 'Carport',
          space_type: type,
          space_type_index: String(index[type]),
          building_number: Number(num),
        },
        data,
      )
      await c.emit('layout', key, layout, source)
      await c.link('property_has_layout', 'property', key)
      if (key !== building) await c.link('layout_has_layout', building, key)
    }
    await space(
      'Building',
      building,
      {
        built_year: b.YrBuilt,
        total_area_sq_ft: b.TotalArea,
        livable_area_sq_ft: positive(b.TotalLivingArea),
        area_under_air_sq_ft: positive(b.TotalHCArea),
      },
      'buildings',
    )
    for (let j = 0; j < b.NumBedrooms; j++)
      await space('Bedroom', 'layout_bed_' + i + '_' + j, { is_exterior: false }, 'buildings')
    for (let j = 0; j < Math.floor(b.NumBaths); j++)
      await space(
        'Full Bathroom',
        'layout_bath_' + i + '_' + j,
        { is_exterior: false },
        'buildings',
      )
    if (b.NumBaths % 1 === 0.5)
      await space(
        'Half Bathroom / Powder Room',
        'layout_half_' + i,
        { is_exterior: false },
        'buildings',
      )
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
    structure.number_of_buildings = buildings.length
    structure.number_of_stories = positive(b.NumStories)
    if (b.GroundFloorArea > 0 && b.GroundFloorArea + b.UpperFloorArea === b.TotalLivingArea) {
      structure.finished_base_area = b.GroundFloorArea
      structure.finished_upper_story_area = positive(b.UpperFloorArea)
    }
    const category = (name) =>
      materials
        .filter((m) => m.Category === name)
        .sort((a, b) => b.Usage - a.Usage)
        .map((m) => upper(m.SubCategory))
    const walls = category('EXTERIOR WALLS')
    const cladding = (s) =>
      ({
        'BRICK ON WOOD': 'Brick',
        'VINYL SIDING': 'Vinyl Siding',
        'CEDAR, BEVELED': 'Wood Siding',
        'ALUMINUM SIDING': 'Metal Siding',
      })[s] || null
    structure.exterior_wall_material_primary = cladding(walls[0])
    structure.exterior_wall_material_secondary =
      { Brick: 'Brick Accent', 'Vinyl Siding': 'Vinyl Accent' }[cladding(walls[1])] || null
    if (category('FOUNDATION')[0] === 'SLAB') structure.foundation_type = 'Slab on Grade'
    if (category('ROOF TYPE')[0] === 'HIP-GABLE') structure.roof_design_type = 'Combination'
    if (/^ASPHALT SHINGLES/.test(category('ROOF MATERIAL')[0]))
      structure.roof_material_type = 'Shingle'
    if (/^CARPET/.test(category('FLOORS')[0])) structure.flooring_material_primary = 'Carpet'
    const finish = category('INTERIOR FINISH')[0]
    structure.interior_wall_surface_material_primary = /^DRYWALL/.test(finish)
      ? 'Drywall'
      : /^PLASTER/.test(finish)
        ? 'Plaster'
        : null
    for (const [j, p] of parts.entries()) {
      const label = upper(p.AppDesc)
      const type = /^BASEMENT/.test(label)
        ? 'Basement'
        : /^ATTACHED GARAGE/.test(label)
          ? 'Attached Garage'
          : /^OPEN PORCH/.test(label)
            ? 'Open Porch'
            : /PORCH/.test(label)
              ? 'Porch'
              : /DECK/.test(label)
                ? 'Deck'
                : /^UPPER FLOOR/.test(label)
                  ? 'Floor'
                  : /PATIO/.test(label)
                    ? 'Patio'
                    : null
      if (!type) continue
      if (type === 'Basement' && label.includes('NO FINISH'))
        structure.unfinished_basement_area = (structure.unfinished_basement_area || 0) + p.Area
      await space(
        type,
        'layout_appendage_' + i + '_' + j,
        {
          size_square_feet: positive(p.Area),
          is_exterior: /Porch|Deck|Patio/.test(type),
          is_finished: label.includes('NO FINISH')
            ? false
            : /FINISHED INTERIOR|NORMAL LIVING AREA/.test(label),
        },
        app,
      )
    }
    for (const [j, m] of misc.entries()) {
      if (m.BldgId !== b.Id) continue
      await improvement(main + '_misc_' + j, 'GeneralBuilding', null, 'misc')
      const type = /CARPORT/.test(m.SubCategory)
        ? 'Carport'
        : /SHED/.test(m.SubCategory)
          ? 'Shed'
          : /BARN/.test(m.SubCategory)
            ? 'Barn'
            : null
      if (type)
        await space(
          type,
          'layout_misc_' + j,
          { size_square_feet: positive(m.Size), built_year: positive(m.YrBuilt) },
          'misc',
        )
    }
    const key = 'structure_' + i
    await c.emit('structure', key, structure, 'buildings', units, app)
    await c.link('layout_has_structure', building, key)
    if (i === 0) await c.link('property_has_structure', 'property', key)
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
    if (features.some((f) => f.SubCategory === 'HEAT/AC FHA/AC')) {
      utility.heating_system_type = 'Central'
      utility.cooling_system_type = 'CentralAir'
    }
    if (category('PLUMBING')[0] === 'AVERAGE') utility.plumbing_fixture_quality = 'Standard'
    if (positive(b.NumFixtures)) utility.plumbing_fixture_count = b.NumFixtures
    if (
      utility.heating_system_type ||
      utility.plumbing_fixture_quality ||
      utility.plumbing_fixture_count
    ) {
      const key = 'utility_' + i
      await c.emit('utility', key, utility, units, ext, 'buildings')
      await c.link('layout_has_utility', building, key)
      if (i === 0) await c.link('property_has_utility', 'property', key)
    }
  }
}

function assessmentValues(r) {
  return {
    property_building_amount: r.TotalBldgValue ?? null,
    property_land_amount: r.TotalLandValue ?? undefined,
    property_market_value_amount: r.FinalValue ?? undefined,
    property_assessed_value_amount: r.AssessedValue ?? undefined,
    property_taxable_value_amount: r.TaxableValue ?? undefined,
  }
}
const cents = (value) => Math.round(value * 100) / 100
// Keep the portal's parcel-wide TaxableValue separate from the assessed
// base after jurisdiction-specific exemptions. Rates are mills per $1,000.
async function charges(c, card, tax, edges) {
  if (!card.ReceiptNo) return []
  const source = 'charges-' + card.RecordYear
  if (c.req(source)?.json?.receiptnum !== card.ReceiptNo) throw Error('Receipt mismatch')
  const items = await c.rows(source, 'TaxDetail', card.RecordYear)
  if (!items.length) return []
  if (cents(items.reduce((sum, r) => sum + r.ItemTotalTax, 0)) !== cents(card.TotalTax))
    throw Error('Tax distribution mismatch')
  const active = items.filter((r) => Number(r.MillageRate) > 0)
  const taxable = (r) => r.ItemValue - r.ItemExmtValue
  if (active.length && active.every((r) => r.ItemValue === card.AssessedValue)) {
    tax.millage_rate = Number(active.reduce((sum, r) => sum + Number(r.MillageRate), 0).toFixed(6))
    for (const [pattern, field] of [
      [/^CITY$/, 'city_taxable_value_amount'],
      [/^COUNTY$/, 'county_taxable_value_amount'],
      [/SCHOOL/, 'school_taxable_value_amount'],
    ]) {
      const values = new Set(active.filter((r) => pattern.test(r.MillageType)).map(taxable))
      if (values.size === 1) tax[field] = [...values][0]
    }
  }
  for (const [i, r] of active.entries()) {
    const type = r.MillageType
    const category =
      { STATE: 'State', COUNTY: 'County', CITY: 'Municipal' }[type] ||
      (/SCHOOL/.test(type) ? 'School District' : null)
    const title = { STATE: 'Alabama', COUNTY: 'Jefferson County', CITY: tidy(r.MunDesc) }[type]
    const entity = 'tax_jurisdiction'
    const name = entity + '_' + i
    if (card.RecordYear === c.year && title) {
      await c.emit(entity, name, { jurisdiction_name: title, jurisdiction_type: category }, source)
      edges.push(['tax_has_tax_jurisdiction', name])
    }
    if (r.ItemExmtValue > 0) {
      const exemption = 'tax_exemption_' + card.RecordYear + '_' + i
      await c.emit(
        'tax_exemption',
        exemption,
        {
          tax_year: card.RecordYear,
          exemption_value: r.ItemExmtValue,
          taxable_value_amount: taxable(r),
          tax_rate: Number(r.MillageRate) / 10,
        },
        source,
      )
      if (title) await c.link('tax_jurisdiction_has_tax_exemption', name, exemption)
    }
  }
  return [source]
}

async function owners(c) {
  const row = c.row
  const mail = upper(row.PROP_MAIL)
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(tidy(row.ZIP_MAIL))
  let address
  if (
    postal &&
    upper(row.CITYMAIL) &&
    upper(row.STATE_Mail) &&
    /^\d+[A-Z]? /.test(mail) &&
    !/#|\b(APT|STE|SUITE|UNIT|BLDG)\b/.test(mail)
  ) {
    address = {
      ...street(mail),
      unit_identifier: null,
      route_number: null,
      city_name: upper(row.CITYMAIL),
      state_code: upper(row.STATE_Mail),
      country_code: 'US',
      postal_code: postal[1],
      plus_four_postal_code: postal[2] && postal[2] !== '0000' ? postal[2] : null,
    }
    await c.emit('normalized_address', 'normalized_address_mail', address, 'gis')
  }
  const names = upper(row.OWNERNAME).split(' & ')
  // An additional string after "&" can be in a different name order, or lack a surname.
  for (const [i, value] of names.entries()) {
    if (i > 0 && !/\b(LLC|INC|CORP|LP)\b/.test(value)) continue
    const p = party(value, true)
    if (!p) continue
    const key = p[0] + '_owner_' + i
    await c.emit(p[0], key, p[1], 'gis')
    await c.link(p[0] + '_has_property', key, 'property')
    if (address) await c.link(p[0] + '_has_mailing_address', key, 'normalized_address_mail')
  }
}
export async function handler(ctx) {
  const c = await assessment(ctx)
  const { row, emit, link, current } = c
  await details(c)
  await owners(c)
  await emit(
    'file',
    'file',
    { name: 'Jefferson County BOE parcel ' + c.id, original_url: ctx.input.captures.sourceUrl },
    'gis',
  )
  await link('property_has_file', 'property', 'file')
  const land = await c.rows('land', 'LandDetail', c.year)
  const size = land.length === 1 ? tidy(land[0].LotSize) : ''
  const dimensions = /^(\d+) X (\d+)$/.exec(size)
  const acres = positive(row.ACRES_APR) || positive(row.GIS_ACRES)
  if (dimensions || acres) {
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
    if (acres) {
      lot.lot_size_acre = acres
      lot.lot_type = acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre'
    }
    if (dimensions) {
      lot.lot_length_feet = Number(dimensions[1])
      lot.lot_width_feet = Number(dimensions[2])
    }
    await emit('lot', 'lot', lot, 'gis', 'land')
    await link('property_has_lot', 'property', 'lot')
  }
  const tax = {
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
    property_building_amount: null,
  }
  const annual = {
    ...tax,
    ...assessmentValues(current),
    tax_year: c.year,
    yearly_tax_amount: Number.isFinite(current.TotalTax) ? cents(current.TotalTax) : undefined,
  }
  const edges = []
  const sources = await charges(c, current, annual, edges)
  await emit('tax', 'tax_current', annual, 'current', ...sources)
  await link('property_has_tax', 'property', 'tax_current')
  for (const [type, to] of edges) await link(type, 'tax_current', to)
  // BOE can already be on the next assessment cycle. Keep it separate from billed tax.
  if (row.RecordYear > c.year && Number.isFinite(row.AssdValue)) {
    await emit(
      'tax',
      'tax_boe',
      { ...tax, tax_year: row.RecordYear, property_assessed_value_amount: row.AssdValue },
      'gis',
    )
    await link('property_has_tax', 'property', 'tax_boe')
  }
  await transfers(c, async (d, i, sale, instrument, file) => {
    const key = 'deed_' + i
    if (instrument) {
      await emit(
        'deed',
        key,
        {
          instrument_number: instrument,
          book: tidy(d.DBook) || undefined,
          page: tidy(d.DPage) === '0' ? undefined : tidy(d.DPage) || undefined,
        },
        'deeds',
      )
      await link('sales_history_has_deed', sale, key)
      if (file) await link('deed_has_file', key, file)
    }
    for (const [j, value] of [...new Set([d.Grantor, d.Grantee].filter(Boolean))].entries()) {
      const p = party(value, true)
      if (!p) continue
      const name = p[0] + '_transfer_' + i + '_' + j
      await emit(p[0], name, p[1], 'deeds')
      await link('sales_history_has_' + p[0], sale, name)
    }
  })
}
