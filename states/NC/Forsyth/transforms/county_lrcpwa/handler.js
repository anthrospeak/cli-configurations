const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const title = (s) => (s ? s.toLowerCase().replace(/(^|[ '-])[a-z]/g, (c) => c.toUpperCase()) : null)

async function context({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const captures = input.captures.captures
  const request = (name) => captures.find((c) => c.name === name).request
  const json = async (name) => JSON.parse(await readCapture(name))
  const key = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(key(name), request)
    await link('source_http_request_has_source_document', key(name), input.capture_documents[name])
  }
  async function entity(type, data, name = type, source = 'parcel') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }

  const p = await json('parcel')
  const id = p.parcelId
  const search = await json('search')
  const rows = search.results.filter((r) => r.formattedPin === p.formattedPin && r.reid === p.reid)
  const land = 'https://lrcpwa.ncptscloud.com/api/'
  if (
    request('search').url !== land + 'SimpleParcelSearch' ||
    request('parcel').url !== land + 'getParcelDetails' ||
    captures.length !== 2 ||
    captures.some((c) => c.request.method !== 'GET') ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    ) ||
    request('search').multiValueQueryString.query.length !== 1 ||
    request('search').multiValueQueryString.query[0] !== p.reid ||
    request('parcel').multiValueQueryString.ParcelId.length !== 1 ||
    request('parcel').multiValueQueryString.ParcelId[0] !== p.id ||
    !/^[1-9]\d{3}-\d{2}-\d{4}\.\d{3}$/.test(id) ||
    typeof p.reid !== 'string' ||
    !/^\d+$/.test(p.reid) ||
    p.formattedPin !== rows[0]?.formattedPin ||
    rows[0]?.isPending ||
    rows[0]?.hasNonMappedParcels ||
    p.reid !== id.replace(/[-.]/g, '') ||
    p.pin + p.pinExt !== p.reid ||
    p.formattedPin + '.' + p.pinExt !== id ||
    String(p.parcelPk) !== p.id ||
    !/^\d+$/.test(p.id) ||
    p.pinMap + '-' + p.pinBlock + '-' + p.pinLot !== p.formattedPin ||
    rows.length !== 1 ||
    p.reid !== rows[0].reid ||
    rows[0].id !== p.id ||
    search.totalCount !== search.results.length ||
    rows[0].propertyDescription !== p.propertyDescription ||
    rows[0].totalPropertyValue !== p.totalPropertyValue ||
    rows[0].propertyAddress1 !== p.propertyAddress1 ||
    rows[0].propertyAddress2 !== p.propertyAddress2 ||
    p.physicalAddressState !== 'NC' ||
    /^(?:UNIT |APT |STE |#)(?:0+|NONE|UNKNOWN|TBD|NA|NULL)$/.test(clean(p.physicalAddressStreetMisc)) ||
    !/^[1-9]\d*[A-Z]?$/.test(p.physicalAddressStreetNumber) ||
    [p.physicalAddressStreetName, p.physicalAddressCity].some(
      (v) =>
        !/[A-Z]/.test(clean(v)) ||
        /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|UNK|NOT ASSIGNED|NO ADDRESS|NO SITUS)\b/.test(
          clean(v),
        ) ||
        /^(UNKNOWN|NOT PROVIDED|UNASSIGNED ADDRESS|NOT ASSIGNED|UNNAMED|NO SITUS|NO STREET|NOT APPLICABLE|PENDING|TBA|UNASSIGNED|UNAVAILABLE|NONE|NULL|N\/?A|TBD|NO ADDRESS|NOT AVAILABLE|VACANT|FORSYTH)$/.test(
          clean(v),
        ),
    ) ||
    /^(00000|99999)$/.test(p.physicalAddressZip) ||
    (p.physicalAddressPlus && !/^\d{4}$/.test(p.physicalAddressPlus)) ||
    !/^\d{5}$/.test(p.physicalAddressZip) ||
    p.isPending ||
    p.nonMappedParcels?.length
  )
    throw invalidSourceRecord;
  const locality =
    [p.physicalAddressCity, p.physicalAddressState, p.physicalAddressZip].join(' ') +
    (p.physicalAddressPlus ? '-' + p.physicalAddressPlus : '')
  if (clean(p.propertyAddress2) !== clean(locality)) throw Error('Conflicting locality')
  const street = [
    p.physicalAddressStreetNumber,
    p.physicalAddressDirectionPrefix,
    p.physicalAddressStreetName,
    p.physicalAddressStreetType,
    p.physicalAddressDirectionSuffix,
    p.physicalAddressStreetMisc,
  ]
    .filter(Boolean)
    .join(' ')
  // The site summary puts the unit last. The detailed physical lines
  // also support it immediately after the street number.
  const alternate = [
    p.physicalAddressStreetNumber,
    p.physicalAddressStreetMisc,
    p.physicalAddressDirectionPrefix,
    p.physicalAddressStreetName,
    p.physicalAddressStreetType,
    p.physicalAddressDirectionSuffix,
  ]
    .filter(Boolean)
    .join(' ')
  if (
    clean(street) !== clean(p.propertyAddress1) ||
    ![clean(street), clean(alternate)].includes(clean(p.locationAddress)) ||
    clean(p.locationAddress) !== clean(p.formattedPhysicalAddress) ||
    p.sectionBuildings.some((b) => b.buildingAddress && clean(b.buildingAddress) !== clean(street)) ||
    p.buildings.some(
      (b) =>
        b.address &&
        clean(b.address) !== clean(street) &&
        !(
          p.physicalAddressStreetMisc &&
          clean(b.address + ' ' + p.physicalAddressStreetMisc) === clean(street)
        ),
    ) ||
    (p.physicalAddressStreetMisc &&
      !/^(?:(?:UNIT |APT |STE |#)[A-Z0-9-]+|[1-9]\d*|[A-Z])$/.test(p.physicalAddressStreetMisc))
  )
    throw invalidSourceRecord;
  const address = {
    street_number: String(p.physicalAddressStreetNumber),
    street_name: clean(p.physicalAddressStreetName),
    street_pre_directional_text: p.physicalAddressDirectionPrefix || null,
    street_post_directional_text: p.physicalAddressDirectionSuffix || null,
    street_suffix_type: title(p.physicalAddressStreetType),
    route_number: null,
    unit_identifier: p.physicalAddressStreetMisc?.replace(/^(UNIT |APT |STE |#)/, '') || null,
    city_name: clean(p.physicalAddressCity),
    county_name: 'Forsyth',
    state_code: 'NC',
    country_code: 'US',
    postal_code: p.physicalAddressZip,
    plus_four_postal_code: p.physicalAddressPlus || null,
  }
  await entity('normalized_address', address)
  await link('normalized_address_has_source_http_request', 'normalized_address', key('search'))
  return { p, id, address, entity, link, request, captures, json, key }
}

async function property({ p, id, entity, link }) {
  const cards = [...p.buildings, ...p.sectionBuildings]
  const b = cards.length === 1 ? cards[0] : null
  const data = {
    parcel_identifier: id,
    property_legal_description_text: p.propertyDescription || null,
    property_type: p.buildings.length || p.sectionBuildings.length ? 'Building' : 'LandParcel',
    zoning: p.zoning || null,
  }
  if (/^(RESIDENTIAL|TOWNHOUSE|MULTI-FAMILY|1\.\d+-SFD|1\.\d+-TownHomes)/.test(p.landClass))
    data.property_usage_type = 'Residential'
  if (/Com (Retail|Services)/i.test(p.landClass)) data.property_usage_type = 'Commercial'
  if (b?.occupancyCode?.endsWith('-Office Buildi')) data.property_usage_type = 'OfficeBuilding'
  if (b?.occupancyCode?.endsWith('-Retail Store')) data.property_usage_type = 'RetailStore'
  if (b?.sections?.length && b.sections.every((s) => s.percentComplete === 100))
    data.build_status = 'Improved'
  if (b) {
    if (b.units > 0 && !/DUPLEX|TRIPLEX/.test(b.description)) data.number_of_units = b.units
    if (/^[12]\d{3}$/.test(b.yearBuilt)) data.property_structure_built_year = Number(b.yearBuilt)
    if (/^[12]\d{3}$/.test(b.effectiveYear)) data.property_effective_built_year = Number(b.effectiveYear)
    if (Number(b.percentComplete) === 100) data.build_status = 'Improved'
    if (b.description === 'SINGLE-FAMILY') data.number_of_units = 1
    if (b.style === 'TOWNHOME' || /TOWNHOME/.test(b.description))
      data.structure_form = 'TownhouseRowhouse'
  }
  await entity('property', data)
  await link('property_has_address', 'property', 'normalized_address')
  // NC civil townships and plat sections are not PLSS coordinates.
  await entity('location', {
    township: null,
    range: null,
    section: null,
    block: /\bBL:([A-Z0-9-]+)/i.exec(p.propertyDescription)?.[1] ?? null,
    lot: /\bLO:([A-Z0-9-]+)/i.exec(p.propertyDescription)?.[1] ?? null,
  })
  await link('property_has_location', 'property', 'location')
  await entity('file', {
    name: 'Forsyth NCPTS land record ' + id,
    original_url: 'https://lrcpwa.ncptscloud.com/api/getParcelDetails?ParcelId=' + p.id,
  })
  await link('property_has_file', 'property', 'file')
}

function blanks(fields) {
  return Object.fromEntries(fields.split(/\s+/).map((k) => [k, null]))
}

function layout(b, index, type, finished, exterior, area = null) {
  return {
    ...blanks(
      'flooring_material_type has_windows window_design_type window_material_type window_treatment_type furnished paint_condition flooring_wear clutter_level visible_damage countertop_material cabinet_style fixture_finish_quality design_style natural_light_quality decor_elements pool_type pool_equipment spa_type safety_features view_type lighting_features condition_issues pool_condition pool_surface_type pool_water_quality',
    ),
    space_type: type,
    space_type_index: String(index),
    building_number: b.buildingCardNumber,
    is_finished: finished,
    is_exterior: exterior,
    size_square_feet: area,
  }
}

function day(stamp) {
  const date = /^(\d{4}-\d\d-\d\d)(?:T|$)/.exec(stamp)?.[1]
  if (!date || date <= '1900-01-01' || new Date(date).toISOString().slice(0, 10) !== date)
    throw invalidSourceRecord;
  return date
}

function transfers(p) {
  const byDeed = new Map()
  for (const row of p.deeds) {
    // Correction and timber instruments do not establish a property transfer.
    if (/^(?:CORRECTION-DEED|TIMBER-DEED|DEED OF TRUST|PLAT|SATISFACTION|EASEMENT)$/.test(row.deedType))
      continue
    if (!/^(?:(?:WARRANTY|SPECIAL-WARRANTY|QUITCLAIM|TRUSTEE)-)?DEED$/.test(row.deedType))
      throw invalidSourceRecord;
    const date = day(row.deedDate)
    const recorded = [row.book, row.page].every(
      (v) => typeof v === 'string' && /^\d+$/.test(v) && /[1-9]/.test(v),
    )
    // One recorded deed can remain on the roll across later ownership changes.
    const key = recorded ? row.book + '/' + row.page + '/' + date : 'row-' + row.deedPk
    if (!byDeed.has(key)) byDeed.set(key, { date, recorded, owners: new Set(), row })
    const t = byDeed.get(key)
    if (
      t.date !== date ||
      row.deedType !== t.row.deedType ||
      (row.salePrice != null && (!Number.isFinite(row.salePrice) || row.salePrice < 0)) ||
      (t.price && row.salePrice > 0 && t.price !== row.salePrice)
    )
      throw invalidSourceRecord;
    if (row.salePrice > 0) t.price = row.salePrice
    for (const name of (row.ownerName || '').split('/'))
      if (name.trim()) t.owners.add(clean(name).replace(/&AMP;/g, '&'))
  }
  for (const [stamp, price] of [
    [p.packageSaleDate, p.packageSalePrice],
    [p.landSaleDate, p.landSalePrice],
  ]) {
    if (!stamp && !price) continue
    const date = day(stamp)
    const same = [...byDeed.values()].filter((t) => t.date === date)
    if (same.length && (!price || same.some((t) => t.price === price))) continue
    if (same.length > 1 || same[0]?.price || (price != null && (!Number.isFinite(price) || price < 0)))
      throw invalidSourceRecord;
    if (same.length) same[0].price = price
    else byDeed.set(date, { date, price: price || undefined, row: {}, owners: new Set() })
  }
  for (const t of byDeed.values()) {
    if (
      t.row.status === 'C' &&
      (t.date !== day(p.deedDate) || t.row.book !== p.deedBook || t.row.page !== p.deedPage)
    )
      throw invalidSourceRecord;
  }
  return [...byDeed.values()].sort((a, b) => b.date.localeCompare(a.date) || a.row.seq - b.row.seq)
}
async function ownership({ p, entity, link }) {
  const parties = new Map()
  async function party(raw, owner) {
    const key = clean(raw).replace(/&AMP;/g, '&')
    if (!owner && /\b(HEIRS|ESTATE|TRUSTEE|ET AL)\b/.test(key)) return
    if (parties.has(key)) return parties.get(key)
    let type, value
    if (owner?.businessName || /\b(?:LLC|INC|COMPANY|CORP|TRUST|LTD|BANK)\b/.test(key)) {
      type = 'company'
      value = { name: owner?.businessName || key, sunbiz_document_number: null }
    } else {
      const m = /^([A-Z '-]+), *([A-Z'-]+)(?: ([A-Z '.-]+))?$/.exec(key)
      if (!owner && !m) return
      const first = owner ? owner.firstName : m[2]
      const suffix = owner?.nameSuffix || /\b(JR|SR|II|III|IV)$/.exec(m?.[3])?.[1]
      const last = owner ? owner.lastName : m[1]
      if (!first || !last) return
      type = 'person'
      value = {
        first_name: title(first),
        last_name: title(last),
        middle_name: title(owner ? owner.middleName : m[3]?.replace(/\b(JR|SR|II|III|IV)$/, '').trim()),
        suffix_name: { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[suffix] || null,
        birth_date: null,
        prefix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      }
    }
    const name = await entity(type, value, type + '_' + parties.size)
    parties.set(key, { type, name })
    return { type, name }
  }

  let mail
  const m =
    /^([1-9]\d*[A-Z]?) (.+ (?:AVE|ST|DR|CT|RD|LN|CIR|PL|WAY|BLVD)(?: (?:UNIT|APT|STE) [A-Z0-9-]+)?)$/.exec(
      clean(p.mailingAddress1),
    )
  if (
    m &&
    !p.mailingAddress2 &&
    !p.mailingAddress3 &&
    p.mailingAddressCity &&
    p.mailingAddressState &&
    /^\d{5}$/.test(p.mailingAddressZip)
  ) {
    const unit = / (?:UNIT|APT|STE) ([A-Z0-9-]+)$/.exec(m[2])
    if (unit) m[2] = m[2].slice(0, unit.index)
    const pre = /^(N|S|E|W|NW|NE|SW|SE) /.exec(m[2])?.[1]
    if (pre) m[2] = m[2].slice(pre.length + 1)
    const suffix = / (AVE|ST|DR|CT|RD|LN|CIR|PL|WAY|BLVD)$/.exec(m[2])
    mail = await entity(
      'normalized_address',
      {
        street_number: m[1],
        street_name: suffix ? m[2].slice(0, suffix.index) : m[2],
        street_suffix_type: title(suffix?.[1]),
        street_pre_directional_text: pre || null,
        street_post_directional_text: null,
        unit_identifier: unit?.[1] || null,
        route_number: null,
        city_name: clean(p.mailingAddressCity),
        state_code: p.mailingAddressState,
        country_code: 'US',
        postal_code: p.mailingAddressZip,
        plus_four_postal_code: p.mailingAddressZipPlus || null,
      },
      'normalized_address_mail',
    )
  }
  if (
    !p.owners.length ||
    clean(p.primaryOwnerName) !== clean(p.owners.map((o) => o.completeName).join(';'))
  )
    throw Error('Unverified primary owner')
  for (const owner of p.owners) {
    const current = await party(owner.completeName, owner)
    if (!current) throw Error('Unresolved current owner')
    await link(current.type + '_has_property', current.name, 'property')
    if (mail) await link(current.type + '_has_mailing_address', current.name, mail)
  }

  for (const [i, t] of transfers(p).entries()) {
    const sale = await entity(
      'sales_history',
      { ownership_transfer_date: t.date, purchase_price_amount: t.price },
      'sales_history_' + i,
    )
    await link('property_has_sales_history', 'property', sale)
    const r = t.row
    if (t.recorded) {
      const kinds = {
        'WARRANTY DEED': 'Warranty Deed',
        'TRUSTEE DEED': "Trustee's Deed",
        'QUITCLAIM DEED': 'Quitclaim Deed',
        'SPECIAL WARRANTY DEED': 'Special Warranty Deed',
      }
      const deed = await entity(
        'deed',
        {
          book: r.book,
          page: r.page,
          deed_type: kinds[r.deedType.replace(/-/g, ' ')] || 'Miscellaneous',
          instrument_number: r.documentNumber || undefined,
        },
        'deed_' + i,
      )
      await link('sales_history_has_deed', sale, deed)
      if (
        r.deedUrl &&
        !r.deedUrl.endsWith(
          '/' + r.book.padStart(6, '0') + '/' + r.page.padStart(6, '0') + '.tif&type=pdf',
        )
      )
        throw Error('Conflicting deed link')
      if (
        r.deedUrl &&
        /^http[s]?:\/\/forsythdeeds\.com\/view_image\.php\?file=re\/\d+\/\d+\.tif&type=pdf$/.test(
          r.deedUrl,
        )
      ) {
        const file = await entity(
          'file',
          { name: 'Deed ' + r.book + '/' + r.page, original_url: r.deedUrl },
          'file_deed_' + i,
        )
        await link('deed_has_file', deed, file)
      }
    }
    for (const raw of t.owners) {
      const who = await party(raw)
      if (who) await link('sales_history_has_' + who.type, sale, who.name)
    }
  }
}

async function construction({ p, entity, link }, b, count) {
  const card = b.buildingCardNumber
  const commercial = !!b.sections
  if (
    !Number.isInteger(card) ||
    card < 1 ||
    (commercial
      ? !b.sections.length || b.sections.some((x) => x.percentComplete !== 100)
      : Number(b.percentComplete) !== 100)
  )
    throw Error('Unresolved building completion')
  const features = (label) =>
    (b.sectionBuildingFeatures || []).filter((f) => f.label === label).map((f) => f.value)
  const roof = features('Roof Cover')
  const design = b.roofType ? [title(b.roofType)] : features('Roof Type')
  const face = features('Exterior Finish')
  const walls = {
    BRICK: 'Brick',
    VINYL: 'Vinyl Siding',
    'Brick Veneer': 'Brick',
    Vinyl: 'Vinyl Siding',
    'Concrete Pre-Cast': 'Precast Concrete',
    'FACE BRK': 'Brick',
    STUCCO: 'Stucco',
  }
  const area = (label) =>
    b.additions.filter((a) => a.additionType.startsWith(label)).reduce((sum, a) => sum + a.area, 0)
  const basement = area('BASEMENT-FIN'),
    unfinished = area('BASEMENT-UNFIN')
  const upper = area('UPPER STORY FINISHED')
  const structure = {
    ...blanks(
      'architectural_style_type attachment_type exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
    ),

    number_of_buildings: count,
    number_of_stories: b.numberOfStories || Number(b.storyHeight) || undefined,
    architectural_style_type: b.style === 'RANCH' ? 'Ranch' : null,
    attachment_type: b.style === 'TOWNHOME' ? 'Attached' : null,
    primary_framing_material: b.frame === 'MASONRY' ? 'Masonry' : null,
    flooring_material_primary: /^CARPET/.test(b.floor) ? 'Carpet' : null,
    finished_basement_area: basement || null,
    unfinished_basement_area: unfinished || null,
    finished_upper_story_area: upper || null,
    finished_base_area:
      b.mainBodyFootprintArea + upper === b.heatedArea ? b.mainBodyFootprintArea : null,
    foundation_type:
      basement + unfinished
        ? basement + unfinished === b.mainBodyFootprintArea
          ? 'Full Basement'
          : 'Partial Basement'
        : null,
    roof_design_type:
      design.length === 1 && ['Hip', 'Flat', 'Gable'].includes(design[0]) ? design[0] : null,
    roof_covering_material:
      roof.includes('Built-Up') && roof.every((x) => ['Built-Up', 'Tar & Gravel'].includes(x))
        ? 'Built-Up Roof'
        : null,
    roof_material_type:
      roof.length === 1 && roof[0] === 'Metal'
        ? 'Metal'
        : b.roofCover === 'Asphalt Shingle'
          ? 'Shingle'
          : null,
    exterior_wall_material_primary: walls[face[0] || b.exterior] || null,
    exterior_wall_material_secondary: null,
  }
  const main = layout(b, 1, 'Building', true, false)
  if (/^[12]\d{3}$/.test(b.yearBuilt)) main.built_year = Number(b.yearBuilt)
  if (b.buildingGrossSqft > 0) main.total_area_sq_ft = b.buildingGrossSqft
  if (b.heatedArea > 0) main.heated_area_sq_ft = b.heatedArea
  const building = await entity('layout', main, 'layout_' + card)
  const shell = await entity('structure', structure, 'structure_' + card)
  await link('property_has_layout', 'property', building)
  await link('property_has_structure', 'property', shell)
  await link('layout_has_structure', building, shell)
  const heatPump = commercial
    ? b.sections.some((sec) =>
        sec.sectionFeatures.some(
          (x) => x.lookupLabel === 'Heat' && x.displayValue === '614-Heat Pump' && x.inputValue === 100,
        ),
      )
    : clean(b.heating) === 'HEAT PUMP'
  if (heatPump || b.airConditioning === 'CENTRAL' || b.totalFixtures > 0) {
    const utility = await entity(
      'utility',
      {
        ...blanks(
          'public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
        ),

        cooling_system_type: b.airConditioning === 'CENTRAL' ? 'CentralAir' : null,
        heating_system_type: heatPump ? 'HeatPump' : b.heating === 'Forced Warm Air' ? 'Central' : null,
        plumbing_fixture_count: b.totalFixtures || undefined,
      },
      'utility_' + card,
    )
    await link('property_has_utility', 'property', utility)
    await link('layout_has_utility', building, utility)
  }
  let i = 1
  async function space(type, exterior, sqft = null, finished = true) {
    const name = await entity(
      'layout',
      layout(b, ++i, type, finished, exterior, sqft),
      'layout_' + card + '_' + i,
    )
    await link('property_has_layout', 'property', name)
    await link('layout_has_layout', building, name)
  }
  for (const a of b.additions) {
    if (!(a.area > 0)) continue
    if (a.code === 'PATI') await space('Patio', true, a.area)
    if (/^OPEN .*PORCH/.test(a.additionType)) await space('Open Porch', true, a.area)
    if (/^FRAME DECK/.test(a.additionType)) await space('Deck', true, a.area)
    if (/^CARPORT /.test(a.additionType)) await space('Carport', true, a.area)
    if (/^BASEMENT-(?:UN)?FIN/.test(a.additionType))
      await space('Basement', false, a.area, !a.additionType.includes('UNFIN'))
    if (a.additionType === 'UPPER STORY FINISHED') await space('Second Floor', false, a.area)
  }
  for (const [type, n] of [
    ['Bedroom', b.bedrooms],
    ['Full Bathroom', b.bathFull],
    ['Half Bathroom / Powder Room', b.bathHalf],
  ])
    for (let j = 0; j < n; j++) await space(type, false)
}
async function assessment({ p, entity, link }, b) {
  if (
    !/^20\d\d$/.test(p.taxYear) ||
    ![p.totalPropertyValue, p.totalBuildingValueAssessed, p.totalLandValueAssessed].every(
      (v) => Number.isFinite(v) && v >= 0,
    ) ||
    p.costTotalValue !== p.totalBuildingValueAssessed + p.totalLandValueAssessed ||
    (p.valueApproach === 'VLAPCOST' &&
      p.totalPropertyValue !== p.costTotalValue &&
      !p.exemptionDescription) ||
    (p.valueApproach === 'VLAPSALESCOMP' && p.totalPropertyValue !== p.salesCompTotalValue) ||
    (p.valueApproach === 'VLAPINCOME' && p.totalPropertyValue !== p.incomeTotalValue)
  )
    throw Error('Inconsistent assessment')
  await entity('tax', {
    tax_year: Number(p.taxYear),
    property_assessed_value_amount: p.totalPropertyValue,
    property_building_amount: p.totalBuildingValueAssessed,
    property_land_amount: p.totalLandValueAssessed,
    building_depreciated_value_amount: b?.totalDepreciatedValue ?? undefined,
    building_replacement_cost_amount: b?.totalAdjustedReplacementValue ?? undefined,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  await link('property_has_tax', 'property', 'tax')
  const districts = [
    ['Forsyth', 'County'],
    [p.city, 'Municipal'],
    [p.fireDistrict, 'Fire District'],
  ]
  for (const name of p.specialDistrict?.split(',') || []) districts.push([name, 'Special District'])
  for (const [i, [name, type]] of districts.entries()) {
    if (!name) continue
    const key = await entity(
      'tax_jurisdiction',
      { jurisdiction_name: name, jurisdiction_type: type },
      'tax_jurisdiction_' + i,
    )
    await link('tax_has_tax_jurisdiction', 'tax', key)
  }
}

async function mapPreparedRecord(helpers) {
  const ctx = await context(helpers)
  const { p, id, entity, link } = ctx
  await property(ctx)
  await entity('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (p.acreage > 0) {
    await entity('lot', {
      lot_size_acre: p.acreage,
      lot_area_sqft:
        p.landLines.length &&
        p.landLines.every((l) => /SQUARE FOOT PRICED$/.test(l.sizeDescription) && l.units > 0)
          ? Math.round(p.landLines.reduce((sum, l) => sum + l.units, 0))
          : Math.round(p.acreage * 43560),
      lot_type: p.acreage > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
    })
    await link('property_has_lot', 'property', 'lot')
  }
  await ownership(ctx)
  const cards = [...p.buildings, ...p.sectionBuildings]
  for (const b of cards) await construction(ctx, b, cards.length)
  await assessment(ctx, cards.length === 1 ? cards[0] : null)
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
