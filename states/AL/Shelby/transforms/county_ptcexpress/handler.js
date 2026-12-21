const tidy = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (value) => tidy(value).toUpperCase()
const parcelKey = (value) => tidy(value).replace(/ /g, '')
function street(value) {
  const tokens = upper(value).replace(/\./g, '').split(' ')
  const cardinal = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' }
  if (tokens.length > 3 && cardinal[tokens.at(-1)])
    tokens[tokens.length - 1] = cardinal[tokens.at(-1)]
  const street_number = tokens.shift()
  const direction = /^(N|S|E|W|NE|SE|NW|SW)$/
  const post = direction.test(tokens.at(-1)) ? tokens.pop() : null
  const pre = direction.test(tokens[0]) && tokens.length > 2 ? tokens.shift() : null
  const names = {
    AVENUE: 'AVE',
    VALLEY: 'VLY',
    GROVE: 'GRV',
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
    /^(AVE|CIR|CT|DR|ST|LN|RD|BLVD|PL|PKWY|TRL|HWY|TER|WAY|TRCE|PT|CV|LOOP|PASS|PATH|RDG|RUN|GLN|SQ|BND|GRV|VLY|XING)$/.test(
      suffix,
    )
  )
    tokens.pop()
  else suffix = null
  if (
    !/^[1-9]\d*[A-Z]?$/.test(street_number) ||
    !tokens.length ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(tokens.join(' ')) ||
    /\b(?:NW|NE|SE|SW|N|W|E|S|UNK|BLDG|LOT|TRLR|INVALID|REDACTED|PENDING|CONFIDENTIAL|MULTIPLE|UNDEFINED|NOT ASSIGNED|TEST)\b|^X+$/.test(
      tokens.join(' '),
    ) ||
    /[;,&/]|\bP\.?O\.? BOX\b/i.test(value) ||
    !/[A-Z]/.test(tokens.join(' ')) ||
    /\b(UNKNOWN|UNASSIGNED|VACANT|TBD|NONE|NULL|NA|N\/A|NO ADDRESS|NO SITUS|NOT AVAILABLE|UNDETERMINED|UNNAMED|UNADDRESSED|NO NAME|NOT ASSIGNED|NO STREET|ADDRESS PENDING|UNAVAILABLE)\b/.test(
      upper(value),
    ) ||
    /#|\b(APT|STE|SUITE|UNIT|BLDG)\b/i.test(value)
  )
    throw invalidSourceRecord;
  return {
    street_number,
    street_name: tokens.join(' '),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
  }
}
function situs(card) {
  const city = upper(card.PropCity)
  const zip = /^(\d{5})(?:-?(\d{4}))?$/.exec(tidy(card.PropZip))
  if (
    upper(card.PropState) !== 'AL' ||
    !zip ||
    (zip && !/^35\d{3}$/.test(zip[1])) ||
    (city &&
      (!/^[A-Z][A-Z '-]+$/.test(city) ||
        /^(UNKNOWN|NONE|NULL|NA|N A|UNASSIGNED|NOT AVAILABLE|TBD|UNK|INVALID|UNAVAILABLE|PENDING|REDACTED|X+)$/.test(
          city,
        )))
  )
    throw Error('Invalid property locality')
  let line = upper(card.PropAddr1)
  const unit = /(?:^|\s)(?:APT\.?|UNIT|STE\.?|SUITE|#)\s*#?([A-Z0-9-]+)$/
  const inline = unit.exec(line)
  const second = upper(card.PropAddr2)
  const other = unit.exec(second)
  if ((second && (!other || other.index !== 0)) || (inline && other && inline[1] !== other[1]))
    throw Error('Ambiguous property unit')
  if (inline) line = line.slice(0, inline.index)
  const unit_identifier = inline?.[1] || other?.[1] || null
  if (
    unit_identifier &&
    (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit_identifier) ||
      /^(0+|NONE|NA|TBD|UNKNOWN|NULL|INVALID|UNK|UNASSIGNED|REDACTED|CONFIDENTIAL|PENDING)$/.test(
        unit_identifier,
      ))
  )
    throw Error('Invalid property unit')
  const legal = upper([card.MetesBounds, card.SubDiv1, card.SubDiv2].join(' '))
  if (
    (tidy(card.CondoUnits) && upper(card.CondoUnits) !== unit_identifier) ||
    (tidy(card.CondoName) || /\bCONDO(?:S|MINIUMS?)?\b/.test(legal) || /\b(?:UNIT|APT|SUITE) #?[A-Z0-9]/.test(legal)) &&
    (!unit_identifier ||
      [...legal.matchAll(/\b(?:UNIT|APT|SUITE) #?([A-Z0-9-]+)/g)].some(
        (m) => m[1] !== unit_identifier,
      ))
  )
    throw invalidSourceRecord;
  return {
    ...street(line.replace(/,$/, '')),
    unit_identifier,
    city_name: city || null,
    state_code: upper(card.PropState),
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] && zip[2] !== '0000' ? zip[2] : null,
    county_name: 'Shelby',
    country_code: 'US',
    route_number: null,
  }
}
async function assessment({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (new Set(captures.map((c) => c.name)).size !== captures.length)
    throw invalidSourceRecord;
  const used = new Set()
  const req = (name) => captures.find((c) => c.name === name)?.request
  const parcelno = req('years')?.json?.parcelno
  if (
    typeof parcelno !== 'string' ||
    !/^\d{2} \d \d{2} \d \d{3} \d{3}\.\d{3}$/.test(parcelno) ||
    req('years').json.proptype !== 'RP'
  )
    throw invalidSourceRecord;
  const id = parcelKey(parcelno)
  const host = 'https://ptcexpress.shelbyal.com'
  async function rows(name, method, year, building) {
    used.add(name)
    const request = req(name),
      body = request?.json
    const records = JSON.parse(await readCapture(name))
    if (
      request?.url !== host + '/Get' + method ||
      request.method !== 'POST' ||
      body?.parcelno !== parcelno ||
      body.tenantUrl !== 'https://ptc.shelbyal.com' ||
      body.expressUrl !== host ||
      body.reserved !== '' ||
      Object.keys(body).sort().join() !==
        [
          'tenantUrl',
          'expressUrl',
          'parcelno',
          'reserved',
          ...(name === 'years' ? ['proptype'] : []),
          ...(year != null || name === 'payments' ? ['recordyear'] : []),
          ...(building ? ['bldgid'] : []),
          ...(method === 'TaxDetail' ? ['receiptnum'] : []),
        ]
          .sort()
          .join() ||
      (year != null && body.recordyear !== year) ||
      (building && body.bldgid !== building.Id) ||
      !Array.isArray(records) ||
      records.some(
        (r) =>
          (name !== 'years' && !r.ParcelNo && !r.ParcelNum) ||
          [r.ParcelNo, r.ParcelNum].some(
            (v) => v != null && (typeof v !== 'string' || v.trim() !== parcelno),
          ) ||
          (year != null && r.RecordYear !== year) ||
          (building &&
            (r.BldgNo !== building.BldgNo ||
              [r.BuildingId, r.BldgId].some((v) => v != null && v !== building.Id))),
      )
    )
      throw invalidSourceRecord;
    return records
  }
  const years = await rows('years', 'ParcelSpecificSearchYears')
  const values = years.map((r) => r.RecordYear)
  if (
    !values.length ||
    values.some((y) => !Number.isInteger(y) || y < 1900) ||
    new Set(values).size !== values.length
  )
    throw Error('Missing or ambiguous assessment years')
  const year = Math.max(...values)
  const cards = await rows('current', 'ParcelDetail', year)
  if (cards.length !== 1) throw Error('Missing or duplicate current parcel')
  const current = cards[0],
    address = situs(current)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(source(name), request)
    if (!input.capture_documents?.[name]) throw Error('Missing document')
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
  await emit('normalized_address', 'normalized_address', address, 'current')
  async function property(extra = {}, ...sources) {
    const legal = tidy(current.MetesBounds)
    await emit(
      'property',
      'property',
      {
        parcel_identifier: id,
        property_type: 'LandParcel',
        property_legal_description_text: legal || null,
        subdivision: tidy(current.SubDiv1) || undefined,
        ...extra,
      },
      'current',
      ...sources,
    )
    await link('property_has_address', 'property', 'normalized_address')
    const field = (v) => (tidy(v) && !/^0+(\.0+)?$/.test(tidy(v)) ? tidy(v) : null)
    const printedLot = /^LOT\s+([0-9]+[A-Z]?)(?=\s|$)/i.exec(legal)?.[1]
    if (printedLot && field(current.Lot1) && printedLot !== field(current.Lot1))
      throw Error('Conflicting lot')
    const lot =
      /\bLOTS\s+([\dA-Z]+\s*&\s*[\dA-Z]+)/i.exec(legal)?.[1] ||
      [field(current.Lot1), field(current.Lot2)].filter(Boolean).join(' & ') ||
      printedLot ||
      null
    await emit(
      'location',
      'location',
      {
        lot,
        block: field(current.Block1) || /\bBLK (\w+)/.exec(legal)?.[1] || null,
        section: field(current.Sec1),
        township: field(current.Township1),
        range: field(current.Range1),
      },
      'current',
    )
    await link('property_has_location', 'property', 'location')
  }
  function complete() {
    if (used.size !== captures.length) throw invalidSourceRecord;
  }
  return { id, req, emit, link, rows, year, years, current, address, property, complete }
}
function party(value, lastFirst = false) {
  const name = tidy(value)
  if (!name || /\b(?:ESTATE|DECEASED|TRUST|ET AL|ET UX|AND|C\/O|UNKNOWN|AFFAIRS)\b| & /i.test(name))
    return null
  if (/\b(LLC|INC|CORP|LTD|LP|COMPANY|BANK|CO LP|CORPORATION|PARTNERSHIP)\b/i.test(name))
    return ['company', { name, sunbiz_document_number: null }]
  if (
    /\b(?:CONSTRUCTION|REALTY|HOLDINGS|INVESTMENTS|PROPERTIES|MORTGAGE|CITY OF|STATE OF|COUNTY|AUTHORITY|CHURCH|ASSOCIATES|SERVICES|SCHOOL|DEPARTMENT|AGENCY)\b/i.test(
      name,
    )
  )
    return null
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

function deedNumber(d) {
  const printed = tidy(d.InstrNum)
  const linked = /[?&]lq=Instrument%3A%22(\d+)%22$/i.exec(tidy(d.DeedUrl))?.[1]
  if (printed && linked && printed !== linked) throw Error('Conflicting deed numbers')
  // Older URL targets can disagree with the printed ledger. Never manufacture an instrument number from the URL.
  const instrument = printed
  const book = tidy(d.DBook), page = tidy(d.DPage)
  if (instrument && (!/^\d+$/.test(instrument) || /^0+$/.test(instrument) ||
      (book && /^\d{4}$/.test(book) && !instrument.startsWith(book)) ||
      (page && /^\d+$/.test(page) && !instrument.endsWith(page))))
    throw invalidSourceRecord;
  return instrument
}

async function transfers(c, onDeed) {
  const deeds = await c.rows('deeds', 'DeedDetail')
  const instruments = await c.rows('instruments', 'LegalInstrByParcelNo')
  for (const row of instruments) {
    if (row.InstNbr && typeof row.InstNbr !== 'string') throw invalidSourceRecord;
  }
  if (
    new Set(deeds.map((d) => d.Id)).size !== deeds.length ||
    deeds.some((d) => !Number.isSafeInteger(d.Id))
  )
    throw invalidSourceRecord;
  deeds.sort((a, b) => b.SaleDate.localeCompare(a.SaleDate))
  for (const [i, d] of deeds.entries()) {
    if (
      typeof d.SaleDate !== 'string' ||
      !/^\d{4}-\d\d-\d\d(?:T00:00:00(?:\.000)?Z)?$/.test(d.SaleDate)
    )
      throw Error('Invalid sale date')
    if (d.InstrNum != null && typeof d.InstrNum !== 'string') throw Error('Invalid instrument type')
    if (d.SalePrice != null && (!Number.isFinite(d.SalePrice) || d.SalePrice < 0))
      throw Error('Invalid sale price')
    const date = d.SaleDate.slice(0, 10)
    if (
      /^(?:1899-12-30|1900-01-01|0000-|0001-)/.test(date) ||
      !/^\d{4}-\d\d-\d\d$/.test(date) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw invalidSourceRecord;
    const instrument = deedNumber(d)
    const matching = instruments.filter(r => instrument && tidy(r.InstNbr) === instrument)
    if (matching.some(r => r.InstDate && r.InstDate.slice(0,10) !== date))
      throw invalidSourceRecord;
    const sale = 'sales_history_' + i
    await c.emit(
      'sales_history',
      sale,
      {
        ownership_transfer_date: date,
        purchase_price_amount:
          d.SalePrice > 0 &&
          (!d.Consideration || d.Consideration === d.SalePrice) &&
          d.IsFullDeed === 1 &&
          !(d.NumParcels > 1 || d.MultiParcel || d.ParcelCount > 1)
            ? d.SalePrice
            : undefined,
      },
      'deeds',
      ...(matching.length ? ['instruments'] : []),
    )
    await c.link('property_has_sales_history', 'property', sale)
    await onDeed(d, i, sale, instrument)
  }
}

const positive = (n) => (Number.isFinite(n) && n > 0 ? n : null)
const residential = (b) =>
  /^(SINGLE FAMILY|GARDEN HOME|DUPLEX|TOWNHOUSE(?: UNIT)?|APARTMENT)$/.test(upper(b.BldgTypeDesc))
function propertyDetails(buildings) {
  if (buildings.length !== 1)
    return buildings.length
      ? {
          build_status: 'Improved',
          property_usage_type: buildings.every((b) => upper(b.BldgTypeDesc) === 'OFFICE')
            ? 'OfficeBuilding'
            : undefined,
        }
      : {}
  const b = buildings[0],
    duplex = upper(b.BldgTypeDesc) === 'DUPLEX'
  return {
    build_status: 'Improved',
    property_effective_built_year: positive(b.EffYrBuilt) || undefined,
    property_usage_type: residential(b)
      ? 'Residential'
      : upper(b.BldgTypeDesc) === 'OFFICE'
        ? 'OfficeBuilding'
        : undefined,
    property_structure_built_year: positive(b.YrBuilt) || undefined,
    structure_form: duplex ? 'Duplex' : upper(b.BldgTypeDesc) === 'TOWNHOUSE UNIT' ? 'TownhouseRowhouse' : undefined,
    number_of_units: duplex
      ? 2
      : /^(SINGLE FAMILY|TOWNHOUSE UNIT)$/.test(upper(b.BldgTypeDesc))
        ? 1
        : positive(b.NumApts) || undefined,
  }
}
async function details(c) {
  const buildings = await c.rows('buildings', 'BldgDetail', c.year)
  if (
    new Set(buildings.map((b) => b.BldgNo)).size !== buildings.length ||
    new Set(buildings.map((b) => b.Id)).size !== buildings.length ||
    buildings.some((b) => !Number.isSafeInteger(b.Id) || !/^0*[1-9]\d*(?: Card 1)?$/.test(b.BldgNo))
  )
    throw invalidSourceRecord;
  const misc = await c.rows('misc', 'MiscImpDetail', c.year)
  // Shelby appraises standalone miscellaneous improvements on separate
  // MISCIMP cards, even where no primary building card exists.
  if (
    new Set(misc.map((m) => m.MiscImpId)).size !== misc.length ||
    misc.some((m) => !Number.isSafeInteger(m.MiscImpId) || !Number.isFinite(m.Value)) ||
    misc.reduce((sum, m) => sum + m.Value, 0) !== c.current.TotalMIValue ||
    buildings.reduce((sum, b) => sum + b.TotalValue, 0) + c.current.TotalMIValue !==
      c.current.TotalBldgValue
  )
    throw Error('Conflicting improvement totals')
  if (
    buildings.length &&
    ['TotalHCArea', 'TotalLivingArea'].some(
      (k) => buildings.reduce((sum, b) => sum + b[k], 0) !== c.current[k],
    )
  )
    throw Error('Conflicting building area')
  await c.emit('parcel', 'parcel', { parcel_identifier: c.id }, 'current')
  const extra = propertyDetails(buildings)
  const homes = misc.filter((m) => /^MANUFACTURED HOME /.test(m.SubCategory))
  if (!buildings.length && homes.length === 1)
    Object.assign(extra, {
      structure_form: 'ManufacturedHousing',
      property_usage_type: 'Residential',
      build_status: 'Improved',
      property_structure_built_year: positive(homes[0].YrBuilt) || undefined,
      property_effective_built_year: positive(homes[0].EffYrBuilt) || undefined,
    })
  await c.property(extra, 'buildings', 'misc')
  await c.link('property_has_parcel', 'property', 'parcel')
  const index = {}
  async function layoutRow(type, key, data, source, building, num) {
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
        // Completed appraised living space is interior. Open exterior areas
        // and carports have no finished interior.
        is_exterior: type === 'Carport',
        is_finished: type !== 'Carport',
        space_type: type,
        space_type_index: String(index[type]),
        building_number: num ? Number(num) : undefined,
      },
      data,
    )
    await c.emit(
      'layout',
      key,
      layout,
      source,
      ...(data.heated_area_sq_ft ? ['extfeature-' + num] : []),
    )
    await c.link('property_has_layout', 'property', key)
    if (building && key !== building) await c.link('layout_has_layout', building, key)
  }

  for (const [j, m] of misc.entries()) {
    const desc = upper(m.SubCategory)
    const tag = 'property_improvement_misc_' + j
    const type = /^POOL /.test(desc)
      ? 'PoolSpaInstallation'
      : /^MANUFACTURED HOME/.test(desc)
        ? 'MobileHomeRV'
        : /PAVING|PAVEMENT/.test(desc)
          ? 'SiteDevelopment'
          : 'GeneralBuilding'
    await c.emit(
      'property_improvement',
      tag,
      {
        improvement_type: type,
        improvement_action: null,
        improvement_status: null,
        contractor_type: null,
        completion_date: null,
      },
      'misc',
    )
    await c.link('property_has_property_improvement', 'property', tag)
    const layout = /^CARPORT/.test(desc)
      ? 'Carport'
      : /WOOD DECK/.test(desc)
        ? 'Deck'
        : /^POOL VINYL/.test(desc)
          ? 'Pool Area'
          : null
    if (layout && m.NoUnits === 1)
      await layoutRow(
        layout,
        'layout_misc_' + j,
        {
          size_square_feet: positive(m.Size),
          built_year: positive(m.YrBuilt) || undefined,
          is_exterior: true,
          is_finished: false,
          ...(layout === 'Pool Area'
            ? { pool_type: 'Vinyl', pool_surface_type: 'Vinyl Liner' }
            : {}),
        },
        'misc',
      )
  }

  for (const [i, b] of buildings.entries()) {
    const num = b.BldgNo.split(' ')[0],
      app = 'appendage-' + num,
      units = 'constunits-' + num,
      ext = 'extfeature-' + num
    const parts = await c.rows(app, 'AppendageDetail', c.year, b)
    const materials = await c.rows(units, 'ConstUnitsDetail', c.year, b)
    const features = await c.rows(ext, 'ExtFeatureDetail', c.year, b)
    // Migrated cards may show zero in both condition columns. Check actual
    // appraised, heated living space and the interior finish schedule.
    if (![0, 100].includes(b.PctCompCond) || ![0, 100].includes(b.PctIntCond) ||
        !positive(b.TotalLivingArea) || !positive(b.Value) ||
        !materials.some(m => m.Category === 'INTERIOR FINISH' && m.Usage > 0) ||
        !positive(b.TotalHCArea))
      throw Error('Unverified living space completion')
    if (!positive(b.TotalArea)) throw Error('Missing building area')
    const building = 'layout_building_' + i
    const space = (type, key, data, source) => layoutRow(type, key, data, source, building, num)
    const heated = features.filter((f) => /^HEAT\/AC FHA(?:\/AC)?$/.test(f.SubCategory))
    if (heated.length === 1 && heated[0].SqFt !== b.TotalHCArea)
      throw Error('Conflicting HVAC area')
    await space(
      'Building',
      building,
      {
        built_year: positive(b.YrBuilt) || undefined,
        total_area_sq_ft: b.TotalArea,
        livable_area_sq_ft: positive(b.TotalLivingArea),
        area_under_air_sq_ft: positive(b.TotalHCArea),
        heated_area_sq_ft: heated.length === 1 ? positive(heated[0].SqFt) || undefined : undefined,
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
    if (!misc.some((m) => /UTILITY|GARAGE|SHED|BARN|CARPORT|HOME/.test(m.SubCategory)))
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
    if (category('FOUNDATION')[0] === 'CONCRETE BLOCK') structure.foundation_material = 'Concrete Block'
    const walls = category('EXTERIOR WALLS')
    const cladding = (s) =>
      ({
        'BRICK ON WOOD': 'Brick',
        'BRICK ON MASONRY': 'Brick',
        'METAL, CORRUGATED': 'Metal Siding',
        'CEDAR, TEXTURE III, 4 X 8': 'Wood Siding',
        'VINYL SIDING': 'Vinyl Siding',
        'CEDAR, BEVELED': 'Wood Siding',
        'ALUMINUM SIDING': 'Metal Siding',
      })[s] || null
    structure.exterior_wall_material_primary = cladding(walls[0])
    structure.exterior_wall_material_secondary =
      { Brick: 'Brick Accent', 'Vinyl Siding': 'Vinyl Accent' }[cladding(walls[1])] || null
    if (/^SLAB(?:,|$)/.test(category('FOUNDATION')[0])) structure.foundation_type = 'Slab on Grade'
    if (/^HIP[ -]GABLE$/.test(category('ROOF TYPE')[0])) structure.roof_design_type = 'Combination'
    if (/^ASPHALT SHINGLES/.test(category('ROOF MATERIAL')[0]))
      structure.roof_material_type = 'Shingle'
    if (category('FOUNDATION')[0] === 'BRICK') structure.foundation_material = 'Brick'
    if (/^METAL STAND SEAM/.test(category('ROOF MATERIAL')[0])) {
      structure.roof_covering_material = 'Metal Standing Seam'
      structure.roof_material_type = 'Metal'
    }
    if (category('ROOF MATERIAL')[0] === 'METAL, CORRUGATED') {
      structure.roof_covering_material = 'Metal Corrugated'
      structure.roof_material_type = 'Metal'
    }
    if (/^WOOD TRUSS/.test(category('ROOF TYPE')[0]))
      structure.roof_structure_material = 'Wood Truss'
    const floor = (s) =>
      ({
        'TILE, CERAMIC': 'Ceramic Tile',
        'TILE CERAMIC': 'Ceramic Tile',
        'LUXURY VINYL PLANK': 'Luxury Vinyl Plank',
        'CARPET & UNDERLAY': 'Carpet',
      })[s] || null
    const floors = category('FLOORS')
    structure.flooring_material_primary = floor(floors[0])
    if (floors.length === 2) structure.flooring_material_secondary = floor(floors[1])
    if (category('INTERIOR FINISH').some((v) => v.startsWith('ACOUSTICAL CEILING, SUSPENDE')))
      structure.ceiling_surface_material = 'Suspended Grid'
    const finish = category('INTERIOR FINISH')[0]
    structure.interior_wall_surface_material_primary = /^DRYWALL/.test(finish)
      ? 'Drywall'
      : /^PLASTER/.test(finish)
        ? 'Plaster'
        : null
    for (const [j, p] of parts.entries()) {
      const label = upper(p.AppDesc)
      const type = [
        [/^BASEMENT/, 'Basement'],
        [/^ATTACHED GARAGE/, 'Attached Garage'],
        [/^OPEN PORCH/, 'Open Porch'],
        [/^SCREENED PORCH/, 'Screened Porch'],
        [/^CLOSED PORCH/, 'Enclosed Porch'],
        [/^CARPORT/, 'Carport'],
        [/DECK/, 'Deck'],
        [/PATIO/, 'Patio'],
        [/^UPPER FLOOR/, 'Floor'],
      ].find(([pattern]) => pattern.test(label))?.[1]
      // No exact canopy or utility room type. Do not turn these into porches or closets.
      if (!type) continue
      const exterior = ['Carport', 'Open Porch', 'Screened Porch', 'Deck', 'Patio'].includes(type)
      const finished = /\bFINISHED INTERIOR|NORMAL LIVING AREA|NORMAL INTERIOR FINISH|FULL FINISH|LIVING QUARTERS/.test(label)
      if (!exterior && !finished && !/NO FINISH|UNFINISHED/.test(label)) continue
      if (type === 'Basement' && finished)
        structure.finished_basement_area = (structure.finished_basement_area || 0) + p.Area
      if (type === 'Basement' && !finished)
        structure.unfinished_basement_area = (structure.unfinished_basement_area || 0) + p.Area
      await space(
        type,
        'layout_appendage_' + i + '_' + j,
        {
          size_square_feet: positive(p.Area),
          is_exterior: exterior,
          is_finished: finished,
        },
        app,
      )
    }
    const key = 'structure_' + i
    await c.emit('structure', key, structure, 'buildings', units, app)
    await c.link('layout_has_structure', building, key)
    if (buildings.length === 1) await c.link('property_has_structure', 'property', key)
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
    if (features.some((f) => f.SubCategory === 'HEAT/AC FHA'))
      utility.heating_system_type = 'Central'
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
      if (buildings.length === 1) await c.link('property_has_utility', 'property', key)
    }
  }
  return { buildings, misc }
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
  if (
    !items.length ||
    items.some(
      (r) =>
        ![r.ItemTotalTax, r.ItemValue, r.ItemExmtValue].every(Number.isFinite) ||
        !tidy(r.MillageRate) ||
        !Number.isFinite(Number(r.MillageRate)) ||
        Number(r.MillageRate) < 0,
    )
  )
    throw Error('Missing tax distribution')
  if (cents(items.reduce((sum, r) => sum + r.ItemTotalTax, 0)) !== cents(card.TotalTax))
    throw Error('Tax distribution mismatch')
  const active = items.filter((r) => Number(r.MillageRate) > 0)
  const taxable = (r) => r.ItemValue - r.ItemExmtValue
  if (
    active.some(
      (r) =>
        r.ItemValue !== card.AssessedValue || r.ItemExmtValue < 0 || r.ItemExmtValue > r.ItemValue,
    )
  )
    throw Error('Inconsistent tax basis')
  if (active.length) {
    if (active.every((r) => r.ItemExmtValue === active[0].ItemExmtValue))
      tax.property_exemption_amount = active[0].ItemExmtValue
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
    const title = { STATE: 'Alabama', COUNTY: 'Shelby County', CITY: tidy(r.MunDesc) }[type]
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
  const row = c.current
  const mailLine = upper(row.Address1)
  const suite = / (?:UNIT|APT|SUITE|STE|#)\s*#?([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(mailLine)
  const mail = suite ? mailLine.slice(0,suite.index) : mailLine
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(tidy(row.Zip))
  let address
  if (
    postal &&
    !/^(00000|99999)$/.test(postal[1]) &&
    !tidy(row.Address2) &&
    !tidy(row.Address3) &&
    upper(row.City) &&
    upper(row.State) &&
    /^\d+[A-Z]? /.test(mail) &&
    !/#|\b(APT|STE|SUITE|UNIT|BLDG)\b/.test(mail)
  ) {
    address = {
      ...street(mail),
      unit_identifier: suite?.[1] || null,
      route_number: null,
      city_name: upper(row.City),
      state_code: upper(row.State),
      country_code: 'US',
      postal_code: postal[1],
      plus_four_postal_code: postal[2] && postal[2] !== '0000' ? postal[2] : null,
    }
    await c.emit('normalized_address', 'normalized_address_mail', address, 'current')
  }
  const owner = upper(row.MigratedOwners)
  // The second part of an ampersand list often lacks the family name.
  const p = party(owner.split(/ & /)[0], true)
  if (!p) return
  const key = p[0] + '_owner_0'
  await c.emit(p[0], key, p[1], 'current')
  await c.link(p[0] + '_has_property', key, 'property')
  if (address) await c.link(p[0] + '_has_mailing_address', key, 'normalized_address_mail')
}
async function mapPreparedRecord(ctx) {
  const c = await assessment(ctx)
  const { emit, link, current } = c
  const { buildings, misc } = await details(c)
  await owners(c)
  await emit(
    'file',
    'file',
    { name: 'Shelby County parcel ' + c.id, original_url: c.req('current').url },
    'current',
  )
  await link('property_has_file', 'property', 'file')
  const land = await c.rows('land', 'LandDetail', c.year)
  const size = land.length === 1 ? tidy(land[0].LotSize) : ''
  const dimensions = /^([1-9]\d*(?:\.\d+)?) X ([1-9]\d*(?:\.\d+)?)$/i.exec(size)
  const acres = positive(Number(current.Acreage)) || positive(current.AppraisedAcreage)
  const paving = misc.filter((m) => /PAVING +(?:CONCRETE|ASPHALT)/.test(m.SubCategory))
  if ((dimensions && dimensions.slice(1).some(v => Number.isInteger(Number(v)))) || acres || positive(current.Sqft) || paving.length) {
    const lot = {
      lot_type: null,
      lot_length_feet: null,
      lot_width_feet: null,
      lot_area_sqft: positive(current.Sqft) ? Math.round(current.Sqft) : null,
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
      if (Number.isInteger(Number(dimensions[1]))) lot.lot_length_feet = Number(dimensions[1])
      if (Number.isInteger(Number(dimensions[2]))) lot.lot_width_feet = Number(dimensions[2])
    }
    if (paving.length && paving.every((m) => m.NoUnits === 1 && positive(m.Size))) {
      lot.paving_area_sqft = paving.reduce((sum, m) => sum + m.Size, 0)
      const types = new Set(
        paving.map((m) => (m.SubCategory.includes('CONCRETE') ? 'Concrete' : 'Asphalt')),
      )
      if (types.size === 1) lot.paving_type = [...types][0]
    }
    await emit('lot', 'lot', lot, 'current', 'land', 'misc')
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
  if (
    buildings.length &&
    buildings.every((b) => positive(b.ReplCost) && Number.isFinite(b.Value))
  ) {
    annual.building_replacement_cost_amount = buildings.reduce((sum, b) => sum + b.ReplCost, 0)
    annual.building_depreciated_value_amount = buildings.reduce((sum, b) => sum + b.Value, 0)
  }
  const edges = []
  const sources = await charges(c, current, annual, edges)
  await emit('tax', 'tax_current', annual, 'current', 'buildings', ...sources)
  await link('property_has_tax', 'property', 'tax_current')
  for (const [type, to] of edges) await link(type, 'tax_current', to)
  await transfers(c, async (d, i, sale, instrument) => {
    const key = 'deed_' + i
    if ((instrument || (tidy(d.DBook) && tidy(d.DPage))) && tidy(d.DBook) !== 'UNR') {
      await emit(
        'deed',
        key,
        {
          instrument_number: instrument || undefined,
          book: tidy(d.DBook) === 'I' ? undefined : tidy(d.DBook) || undefined,
          page:
            tidy(d.DBook) === 'I' || tidy(d.DPage) === '0' ? undefined : tidy(d.DPage) || undefined,
        },
        'deeds',
      )
      await link('sales_history_has_deed', sale, key)
    }
    const parties = [...new Set([d.Grantor, d.Grantee].map(upper).filter(Boolean))].map((v) =>
      party(v.split(/ & | AND /)[0], true),
    )
    for (const [j, p] of parties.entries()) {
      if (!p) continue
      const name = p[0] + '_transfer_' + i + '_' + j
      await emit(p[0], name, p[1], 'deeds')
      await link('sales_history_has_' + p[0], sale, name)
    }
  })
  c.complete()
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
