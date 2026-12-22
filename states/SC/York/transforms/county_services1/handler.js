const norm = (s) =>
  String(s ?? '')
    .trim()
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  LN: 'Ln',
  LANE: 'Ln',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  ST: 'St',
  STREET: 'St',
  TRL: 'Trl',
  TRAIL: 'Trl',
  PL: 'Pl',
  PLACE: 'Pl',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  TER: 'Ter',
  RUN: 'Run',
  LOOP: 'Loop',
  XING: 'Xing',
}
function siteAddress(raw) {
  const line = norm(raw).replace(/ ,/g, ',').replace(/,$/, '')
  const unit = line.match(/,? (?:APT|UNIT|STE|SUITE|#) *([A-Z0-9-]+)$/)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const street_post_directional_text = dir(parts.at(-1))
  if (street_post_directional_text) parts.pop()
  const street_suffix_type = suffix[parts.pop()]
  const street_pre_directional_text = parts.length > 1 ? dir(parts[0]) : null
  if (street_pre_directional_text) parts.shift()
  const street_name = parts.join(' ')
  if (
    parts
      .slice(0, -1)
      .some((word, i) => suffix[word] && /^\d/.test(parts[i + 1]))
  )
    throw Error('Multiple numbered streets')
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(street_number) ||
    !street_suffix_type ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    /\b(?:UNKNOWN|UNK|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:UNKNOWN|NONE|NULL|TBD)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'York',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_pre_directional_text,
    street_post_directional_text,
    street_suffix_type,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}

function one(list, label) {
  if (list.length !== 1) throw Error('Expected one ' + label)
  return list[0]
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  const requests = {}
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  for (const { name, request } of captures) {
    requests[name] = request
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
  }
  async function emit(type, key, value, source) {
    await writeJson(key, value)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_' + source,
    )
  }
  async function features(name) {
    const data = JSON.parse(await readCapture(name))
    if (data.error || data.exceededTransferLimit || !data.features)
      throw invalidSourceRecord;
    return data.features
  }
  const id = requests.parcels.multiValueQueryString.where[0].match(
    /^TAXMAPID='(\d{10})'$/,
  )?.[1]
  if (
    !id ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;

  const parcel = one(await features('parcels'), 'parcel')
  const p = parcel.attributes
  if (
    p.ParcelID !== id ||
    p.TAXMAPID !== id ||
    !Number.isSafeInteger(p.AprAccNum) ||
    p.AprAccNum <= 0
  )
    throw invalidSourceRecord;
  const a = siteAddress(p.PropertyAddress)
  const legalUnit = norm(p.LegalDescription).match(
    /^UNIT #?([A-Z0-9-]+)\b/,
  )?.[1]
  if (legalUnit && a.unit_identifier && legalUnit !== a.unit_identifier)
    throw Error('Conflicting parcel unit')
  if (legalUnit) a.unit_identifier = legalUnit
  if (
    /^RESIDENTIAL/.test(p.LandUseDesc) &&
    /^(?:MULTIPLE|VARIOUS)\b/.test(norm(p.LegalDescription))
  )
    throw Error('Multiple sites')
  await emit('normalized_address', 'normalized_address', a, 'parcels')
  const rows = {}
  for (const table of [
    'PropMain',
    'Ownership',
    'Land',
    'Buildings',
    'BuildingSketchArea',
    'Sfyi',
    'DeedHistory',
  ]) {
    const key = table.toLowerCase()
    if (
      requests[key].multiValueQueryString.where[0] !==
      'PropertyID=' + p.AprAccNum
    )
      throw Error('Wrong assessor request')
    rows[table] = (await features(key)).map((f) => f.attributes)
    if (
      rows[table].some(
        (r) => (r.PropertyID ?? r.propertyid ?? r.Propertyid) !== p.AprAccNum,
      )
    )
      throw invalidSourceRecord;
  }
  const apartments = /APARTMENT/i.test(p.BldgTypeDesc)
  const nursing = /CONVALESCENT/i.test(p.BldgTypeDesc)
  const property = {
    parcel_identifier: id,
    property_legal_description_text: p.LegalDescription?.trim() || null,
    property_type: 'LandParcel',
  }
  if (p.BldgTypeDesc === 'Residential')
    property.property_usage_type = 'Residential'
  if (nursing) property.property_usage_type = 'SanitariumConvalescentHome'
  else if (apartments || /^RESIDENTIAL/.test(p.LandUseDesc))
    property.property_usage_type = 'Residential'
  else if (/^COMMERCIAL/.test(p.LandUseDesc))
    property.property_usage_type = 'Commercial'
  if (p.ImprovedStatus === 'Improved') property.build_status = 'Improved'
  if (p.YearBuilt > 1000) property.property_structure_built_year = p.YearBuilt
  if (p.subdivision?.trim()) property.subdivision = p.subdivision.trim()
  const units = Number(p.Complex?.match(/\b(\d+)\s+(?:TOTAL\s+)?UNITS\b/i)?.[1])
  if (apartments && units && !/\bWITH\b/i.test(p.Complex)) {
    property.number_of_units = units
    if (units > 10) property.structure_form = 'MultiFamilyMoreThan10'
  }
  if (
    rows.Buildings.length &&
    rows.Buildings.every(
      (b) => Number.isInteger(b.ResidentialUnits) && b.ResidentialUnits > 0,
    )
  )
    property.number_of_units = rows.Buildings.reduce(
      (s, b) => s + b.ResidentialUnits,
      0,
    )
  await emit('property', 'property', property, 'parcels')
  await link('property_has_address', 'property', 'normalized_address')

  await emit(
    'location',
    'location',
    {
      lot:
        p.LotNumber?.trim() ||
        p.LegalDescription?.match(/^LOT +(\d+)\b/i)?.[1] ||
        null,
      block: null,
      township: null,
      range: null,
      section: null,
      latitude: null,
      longitude: null,
    },
    'parcels',
  )
  await link('property_has_location', 'property', 'location')
  const history = rows.DeedHistory.sort(
    (a, b) => b.SaleDate - a.SaleDate || b.OBJECTID - a.OBJECTID,
  )
  if (
    p.TransferBook &&
    p.TransferPage &&
    !history.some(
      (r) =>
        r.Book === p.TransferBook &&
        r.Page === p.TransferPage &&
        (!p.DateSold || r.SaleDate === p.DateSold) &&
        (p.SalePrice == null || p.SalePrice === r.SalePrice),
    )
  )
    throw Error('Conflicting parcel transfer')
  if (new Set(history.map((r) => r.OBJECTID)).size !== history.length)
    throw Error('Repeated York deed row')
  if (!history.length) throw Error('No York transfers')
  const primary =
    history.find(
      (r) => r.Book === p.TransferBook && r.Page === p.TransferPage,
    ) || history[0]
  for (const [i, r] of history.entries()) {
    if (!Number.isFinite(r.SaleDate)) throw Error('Undated transfer')
    const key = r === primary ? 'sales_history' : 'sales_history_' + (i + 1)
    const sale = {
      ownership_transfer_date: new Date(r.SaleDate).toISOString().slice(0, 10),
    }
    if (Number.isFinite(r.SalePrice) && r.SalePrice >= 0)
      sale.purchase_price_amount = r.SalePrice
    await emit('sales_history', key, sale, 'deedhistory')
    await link('property_has_sales_history', 'property', key)
    if (r.Book && r.Page) {
      const deed = 'deed_' + (i + 1)
      await emit('deed', deed, { book: r.Book, page: r.Page }, 'deedhistory')
      await link('sales_history_has_deed', key, deed)
    }
    for (const [role, value] of [
      ['grantor', r.Grantors],
      ['grantee', r.Grantees],
    ]) {
      const name = value?.trim()
      if (!name || /[;&]/.test(name)) continue
      // Party links are undirected as to buyer/seller. Do not turn a
      // historical party into a present owner.
      const organization =
        /\b(?:LLC|INC|CORP|CO|LIMITED|PTNRSHIP|ENTERPRISES|PROPERTIES|CENTER|ESTATE|COMPANY|REALTY|PARTNERSHIP|APARTMENTS|BUILDERS AND DEVELOPERS|BANK|LTD|ASSOCIATES)\b/.test(
          name,
        ) ||
        [p.Owner1, p.Owner2, p.Owner3].some(
          (owner) =>
            owner &&
            name.length >= 20 &&
            owner.startsWith(name) &&
            /\b(LLC|INC|CORP)\b/.test(owner),
        )
      const person =
        name.match(/^([A-Z]+) +([A-Z]+) +([A-Z])(?: (II|III|IV))?$/) ||
        (p.Owner1 === name || p.Owner2 === name
          ? name.match(/^([A-Z]+) ([A-Z]+)(?: ([A-Z]+))?$/)
          : null)
      if (!organization && !person) continue
      const type = organization ? 'company' : 'person'
      const party = type + '_' + role + '_' + (i + 1)
      const title = (s) => s[0] + s.slice(1).toLowerCase()
      await emit(
        type,
        party,
        organization
          ? { name, sunbiz_document_number: null }
          : {
              birth_date: null,
              prefix_name: null,
              suffix_name: person[4] || null,
              us_citizenship_status: null,
              veteran_status: null,
              last_name: title(person[1]),
              first_name: title(person[2]),
              middle_name: person[3] ? title(person[3]) : null,
            },
        'deedhistory',
      )
      await link('sales_history_has_' + type, key, party)
    }
  }
  await link(
    'property_has_source_http_request',
    'property',
    'source_http_request_buildings',
  )
  const buildings = rows.Buildings.sort(
    (a, b) => a.BuildingSequence - b.BuildingSequence,
  )
  if (
    !buildings.length ||
    buildings.length !== p.BuildingCount ||
    new Set(buildings.map((b) => b.BuildingID)).size !== buildings.length
  )
    throw Error('Incomplete building inventory')
  if (
    rows.BuildingSketchArea.some(
      (s) => !buildings.some((b) => b.BuildingID === s.BuildingID),
    )
  )
    throw invalidSourceRecord;
  const paving = rows.Sfyi.filter(
    (s) =>
      /PAVING/i.test(s.SfyiDescription) && s.UomDescription === 'Square Feet',
  )
  const pools = rows.Sfyi.filter((s) =>
    /POOL/i.test(s.SfyiDescription + ' ' + s.ManualDescription),
  )
  const structures = new Map()
  let index = 0
  async function layout(type, b, area, finished, exterior, source, extra = {}) {
    const key = 'layout_' + ++index
    const fields = {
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
      space_type: type,
      space_type_index: String(index),
      size_square_feet: area,
      is_finished: finished,
      is_exterior: exterior,
      ...extra,
    }
    if (b) fields.building_number = b.BuildingSequence
    if (b) fields.built_year = b.YearBuilt
    await emit('layout', key, fields, source)
    if (source === 'buildingsketcharea')
      await link(
        'layout_has_source_http_request',
        key,
        'source_http_request_buildings',
      )
    await link('property_has_layout', 'property', key)
    return key
  }
  for (const b of buildings) {
    if (
      !Number.isInteger(b.YearBuilt) ||
      b.YearBuilt < 1000 ||
      !(b.grossarea > 0)
    )
      throw Error('Undated or unsized construction')
    const sketch = rows.BuildingSketchArea.filter(
      (s) => s.BuildingID === b.BuildingID,
    )
    const base = sketch.find((s) => s.SubAreaDescription === 'Commercial Area')
    const extra = {}
    if (b.PercentAirConditioned === 100 && b.finishedarea > 0)
      extra.area_under_air_sq_ft = b.finishedarea
    if (b.PercentHeated === 100 && b.finishedarea > 0)
      extra.heated_area_sq_ft = b.finishedarea
    if (b.BuildingTypeDescription === 'Residential' && b.finishedarea > 0)
      extra.livable_area_sq_ft = b.finishedarea
    const key = await layout(
      'Building',
      b,
      b.grossarea,
      b.finishedarea > 0,
      false,
      'buildings',
      extra,
    )
    const frame = {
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
      number_of_buildings: buildings.length,
    }

    for (const [name, k] of [
      ['1 FLOOR LIVING', 'finished_base_area'],
      ['2ND FLOOR LIVING', 'finished_upper_story_area'],
      ['Basement finished', 'finished_basement_area'],
    ]) {
      const areas = sketch.filter((s) => s.SubAreaDescription === name)
      if (areas.length) frame[k] = areas.reduce((n, r) => n + r.FinishedArea, 0)
    }
    const stories = Number(b.StoryHeight)
    // Exclude inconsistent story counts when the finished footprint
    // and finished area show a different integer number of levels.
    if (
      stories > 0 &&
      !(stories === 1 && frame.finished_upper_story_area > 0) &&
      (!base?.Area ||
        base.FinishedArea <= base.Area ||
        base.FinishedArea / base.Area === stories)
    )
      frame.number_of_stories = stories
    if (
      base?.Area > 0 &&
      base.FinishedArea >= base.Area &&
      base.FinishedArea === b.finishedarea
    ) {
      frame.finished_base_area = base.Area
      if (base.FinishedArea > base.Area)
        frame.finished_upper_story_area = base.FinishedArea - base.Area
    }
    if (b.ExteriorWallDescription === 'BRICK')
      frame.exterior_wall_material_primary = 'Brick'
    const signature = JSON.stringify(frame)
    if (!structures.has(signature)) {
      const node = 'structure_' + (structures.size + 1)
      structures.set(signature, node)
      await emit('structure', node, frame, 'buildings')
      if (sketch.length)
        await link(
          'structure_has_source_http_request',
          node,
          'source_http_request_buildingsketcharea',
        )
    }
    await link('layout_has_structure', key, structures.get(signature))
    if (b === buildings[0])
      await link(
        'property_has_structure',
        'property',
        structures.get(signature),
      )
    for (const [field, type] of [
      ['Baths', 'Full Bathroom'],
      ['HalfBaths', 'Half Bathroom / Powder Room'],
      ['ThreeQuarterBaths', 'Three-Quarter Bathroom'],
    ]) {
      if (Number.isInteger(b[field]) && b[field] > 0)
        for (let n = 0; n < b[field]; n++)
          await layout(type, b, null, true, false, 'buildings')
    }
    for (const s of sketch) {
      const type = {
        'Wood Deck': 'Deck',
        'Slab/Patio': 'Patio',
        '1 FLOOR LIVING': 'First Floor',
        '2ND FLOOR LIVING': 'Second Floor',
        'Basement finished': 'Basement',
        'COMM COV PCH': 'Porch',
        'COMMERCIAL COURTYARD': 'Courtyard',
        'PATIO STONE/BRICK': 'Patio',
        'Storage - Finished': 'Storage Room',
        'Porch Enclosed': 'Enclosed Porch',
        'Porch (Raised C/R)': 'Porch',
      }[s.SubAreaDescription]
      if (!type) continue
      await layout(
        type,
        b,
        s.Area,
        s.FinishedArea > 0 || s.SubAreaDescription === 'Storage - Finished',
        !['Storage Room', 'First Floor', 'Second Floor', 'Basement'].includes(
          type,
        ),
        'buildingsketcharea',
      )
    }
  }
  for (const pool of pools) {
    if (
      pool.UomDescription === 'Square Feet' &&
      pool.NumberOfUnits > 0 &&
      pool.YearBuilt >= 1000
    )
      await layout(
        'Pool Area',
        null,
        pool.NumberOfUnits,
        true,
        pool.AttachedDescription === 'Detached',
        'sfyi',
        { built_year: pool.YearBuilt },
      )
  }
  const main = one(rows.PropMain, 'assessor account')
  if (
    main.ParcelID !== id ||
    (main.LocationStartNumber != null &&
      String(main.LocationStartNumber) !== a.street_number) ||
    (main.StreetName &&
      main.LocationStartNumber != null &&
      Object.entries(
        siteAddress(main.LocationStartNumber + ' ' + main.StreetName),
      ).some(([key, value]) => value !== null && a[key] !== value)) ||
    (main.FormattedAddress &&
      JSON.stringify(siteAddress(main.FormattedAddress)) !==
        JSON.stringify(siteAddress(p.PropertyAddress)))
  )
    throw invalidSourceRecord;
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'parcels')
  await link('property_has_parcel', 'property', 'parcel')
  await link(
    'property_has_source_http_request',
    'property',
    'source_http_request_propmain',
  )
  const rings = parcel.geometry.rings
  if (rings.length === 1) {
    await emit(
      'geometry',
      'geometry_parcel',
      {
        polygon: rings[0].map(([longitude, latitude]) => ({
          longitude,
          latitude,
        })),
      },
      'parcels',
    )
    await link('parcel_has_geometry', 'parcel', 'geometry_parcel')
  }
  const land =
    rows.Land.length === 1 && rows.Land[0].UOMDesc === 'Acreage'
      ? rows.Land[0]
      : null
  const acres = land?.Area || p.deededacres
  if (acres > 0) {
    const lot = {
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
      lot_size_acre: acres,
      lot_area_sqft: Math.round(acres * 43560),
      lot_type:
        acres > 0.25
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
    }
    if (paving.length)
      lot.paving_area_sqft = paving.reduce((sum, r) => sum + r.NumberOfUnits, 0)
    await emit('lot', 'lot', lot, land ? 'land' : 'parcels')
    await link('property_has_lot', 'property', 'lot')
    if (paving.length)
      await link(
        'lot_has_source_http_request',
        'lot',
        'source_http_request_sfyi',
      )
  }
  for (const [i, r] of rows.Ownership.entries()) {
    const parties = [
      [r.ownerlastname, r.OwnerFirstName, r.OwnerMiddleName, r.OwnerSuffix],
      [r.owner2lastname, r.Owner2FirstName, r.Owner2MiddleName, r.owner2suffix],
      [r.Owner3LastName, r.Owner3Firstname, r.Owner3MiddleName, r.Owner3Suffix],
    ]
    for (let [n, [last, first, middle, suffixName]] of parties.entries()) {
      const owner = last?.trim()
      first = first?.trim()
      middle = middle?.trim()
      if (!owner) continue
      const human = !!first
      if (
        !human &&
        !/\b(?:LLC|INC|CORP|BANK|ENTERPRISES|PROPERTIES|COMPANY|LTD)\b/.test(
          owner,
        )
      )
        continue
      const type = human ? 'person' : 'company',
        key = type + '_owner_' + i + '_' + n
      const title = (s) =>
        s
          ?.trim()
          .toLowerCase()
          .replace(/(^|[ -])[a-z]/g, (c) => c.toUpperCase()) || null
      await emit(
        type,
        key,
        human
          ? {
              birth_date: null,
              prefix_name: null,
              us_citizenship_status: null,
              veteran_status: null,
              first_name: title(first),
              middle_name: title(middle),
              last_name: title(owner),
              suffix_name:
                { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[
                  norm(suffixName)
                ] || null,
            }
          : { name: owner, sunbiz_document_number: null },
        'ownership',
      )
      await link(type + '_has_property', key, 'property')
      const line = [r.StreetAddress1, r.StreetAddress2, r.StreetAddress3]
        .map(norm)
        .find((s) => /^\d+ /.test(s))
      const m = line?.match(
        /^(\d+) (.+?) ([A-Z]+)(?: (?:STE|UNIT|APT) ([\w-]+))?$/,
      )
      const zip = r.PostalCode?.match(/^(\d{5})(?:-(\d{4}))?$/)
      if (
        m &&
        suffix[m[3]] &&
        zip &&
        r.City &&
        r.StateProvince &&
        !r.ForeignAddressFlag &&
        !/\b[NSEW]\b/.test(m[2])
      ) {
        const address = 'normalized_address_mail_' + i + '_' + n
        await emit(
          'normalized_address',
          address,
          {
            country_code: 'US',
            state_code: r.StateProvince,
            city_name: norm(r.City),
            postal_code: zip[1],
            plus_four_postal_code: zip[2] || null,
            street_number: m[1],
            street_name: m[2],
            street_suffix_type: suffix[m[3]],
            street_pre_directional_text: null,
            street_post_directional_text: null,
            unit_identifier: m[4] || r.ApartmentUnitNumber || null,
            route_number: null,
          },
          'ownership',
        )
        await link(type + '_has_mailing_address', key, address)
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
