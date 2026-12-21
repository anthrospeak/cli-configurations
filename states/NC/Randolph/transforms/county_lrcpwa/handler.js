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
  const id = p.pin
  const search = await json('search')
  const rows = search.results.filter((r) => r.formattedPin?.replace(/-/g, '') === p.pin)
  const land = 'https://lrcpwa.ncptscloud.com/api/'
  if (
    captures.length !== 2 ||
    typeof id !== 'string' ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some((v) => v != null && v !== id) ||
    request('search').method !== 'GET' ||
    request('parcel').method !== 'GET' ||
    request('search').multiValueQueryString.query.length !== 1 ||
    request('search').multiValueQueryString.pageIndex.join() !== '0' ||
    request('search').multiValueQueryString.pageSize.join() !== '50' ||
    request('parcel').multiValueQueryString.ParcelId.length !== 1 ||
    request('search').url !== land + 'SimpleParcelSearch' ||
    request('parcel').url !== land + 'getParcelDetails' ||
    request('search').multiValueQueryString.query[0] !== id ||
    request('parcel').multiValueQueryString.ParcelId[0] !== p.id ||
    !/^\d{10}$/.test(id) ||
    typeof p.reid !== 'string' ||
    !/^\d+$/.test(p.reid) ||
    p.formattedPin !== rows[0]?.formattedPin ||
    rows[0]?.isPending ||
    rows[0]?.hasNonMappedParcels ||
    p.parcelId !== id ||
    p.pinExt !== '000' ||
    rows.length !== 1 ||
    p.reid !== rows[0].reid ||
    String(p.parcelPk) !== p.id ||
    rows[0].owners?.length !== p.owners.length ||
    rows[0].owners.some(
      (o) => !p.owners.some((v) => o.ownerPk === v.ownerPk && o.completeName === v.completeName),
    ) ||
    rows[0].id !== p.id ||
    search.totalCount !== search.results.length ||
    rows[0].propertyDescription !== p.propertyDescription ||
    rows[0].totalPropertyValue !== p.totalPropertyValue ||
    rows[0].propertyAddress1 !== p.propertyAddress1 ||
    rows[0].propertyAddress2 !== p.propertyAddress2 ||
    p.physicalAddressState !== 'NC' ||
    !/^[1-9]\d*[A-Z]?$/.test(p.physicalAddressStreetNumber) ||
    [p.physicalAddressStreetName, p.physicalAddressCity].some(
      (v) =>
        !/[A-Z]/.test(clean(v)) ||
        /^(UNKNOWN|NOT PROVIDED|UNASSIGNED ADDRESS|NOT ASSIGNED|UNNAMED|NO SITUS|NO STREET|NOT APPLICABLE|PENDING|TBA|UNASSIGNED|UNAVAILABLE|NONE|NULL|N\/?A|TBD|NO ADDRESS|NOT AVAILABLE|VACANT|RANDOLPH)$/.test(
          clean(v),
        ),
    ) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(clean(p.physicalAddressStreetName)) ||
    !/^[A-Z][A-Z '-]*$/.test(clean(p.physicalAddressCity)) ||
    /\b(?:PO BOX|P O BOX|MULTIPLE|UNKNOWN|UNASSIGNED|UNNAMED|NO ADDRESS|NO SITUS|VACANT|TBD|UNIT|APT|STE|SUITE)\b/.test(
      clean(p.physicalAddressStreetName),
    ) ||
    /^0+$|^99999$/.test(p.physicalAddressZip) ||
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
  if (
    clean(street) !== clean(p.propertyAddress1) ||
    clean(street) !== clean(p.locationAddress) ||
    clean(street) !== clean(p.formattedPhysicalAddress) ||
    p.buildings.some((b) => b.address && clean(b.address) !== clean(street)) ||
    (p.physicalAddressStreetMisc &&
      !/^(?:UNIT |APT |#)(?!0+$|UNKNOWN$|TBD$)[A-Z0-9-]+$/.test(p.physicalAddressStreetMisc))
  )
    throw invalidSourceRecord;
  const address = {
    street_number: String(p.physicalAddressStreetNumber),
    street_name: clean(p.physicalAddressStreetName),
    street_pre_directional_text: p.physicalAddressDirectionPrefix || null,
    street_post_directional_text: p.physicalAddressDirectionSuffix || null,
    street_suffix_type: title(p.physicalAddressStreetType),
    route_number: null,
    unit_identifier: p.physicalAddressStreetMisc?.replace(/^(UNIT |APT |#)/, '') || null,
    city_name: clean(p.physicalAddressCity),
    county_name: 'Randolph',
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
  const b = p.buildings.length === 1 ? p.buildings[0] : null
  const data = {
    parcel_identifier: id,
    property_legal_description_text: p.propertyDescription || null,
    property_type: p.buildings.length || p.sectionBuildings.length ? 'Building' : 'LandParcel',
    zoning: p.zoning || null,
  }
  if (p.owners.length === 1 && p.owners[0].additionalName === 'LIFE ESTATE')
    data.ownership_estate_type = 'LifeEstate'
  if (/^(SINGLE FAMILY RES|RESIDENTIAL|TOWNHOUSE|MULTI-FAMILY)/.test(p.landClass))
    data.property_usage_type = 'Residential'
  if (b) {
    if (b.units > 0 && !/DUPLEX|TRIPLEX/.test(b.description)) data.number_of_units = b.units
    if (/^[12]\d{3}$/.test(b.yearBuilt)) data.property_structure_built_year = Number(b.yearBuilt)
    if (/^[12]\d{3}$/.test(b.effectiveYear)) data.property_effective_built_year = Number(b.effectiveYear)
    if (Number(b.percentComplete) === 100) data.build_status = 'Improved'
    else if (Number(b.percentComplete) > 0 && Number(b.percentComplete) < 100)
      data.build_status = 'UnderConstruction'
    if (/TOWNHOME/.test(b.description)) data.structure_form = 'TownhouseRowhouse'
  }
  const subdivision = /^([^;]+)(?:;L[0-9-]+ PL:PB| LO:[0-9]+ PH:)/.exec(p.propertyDescription)?.[1]
  if (subdivision) data.subdivision = subdivision
  await entity('property', data)
  await link('property_has_address', 'property', 'normalized_address')
  // NC civil townships and plat sections are not PLSS coordinates.
  await entity('location', {
    township: null,
    range: null,
    section: null,
    block: /(?:^| )(?:BLK |BLOCK |B(?=\d))([A-Z0-9-]+)\b/.exec(p.propertyDescription)?.[1] ?? null,
    lot:
      /;L([0-9-]+)\b/.exec(p.propertyDescription)?.[1] ??
      /\b(?:LO:|LOT ) *([A-Z0-9-]+)/.exec(p.propertyDescription)?.[1] ??
      /^(\d+) (?:S\d|PB ?\d|B\d)/.exec(p.propertyDescription)?.[1] ??
      null,
  })
  await link('property_has_location', 'property', 'location')
  await entity('file', {
    name: 'Randolph NCPTS land record ' + id,
    original_url: 'https://lrcpwa.ncptscloud.com/api/getParcelDetails?ParcelId=' + p.id,
  })
  await link('property_has_file', 'property', 'file')
}

function blanks(fields) {
  return Object.fromEntries(fields.split(/\s+/).map((k) => [k, null]))
}

function building(p) {
  if (p.buildings.length !== 1 || p.sectionBuildings.length)
    throw Error('Expected one residential building card')
  const b = p.buildings[0]
  if (
    b.description !== 'SINGLFAM' ||
    clean(b.address) !== clean(p.propertyAddress1) ||
    !/^[12]\d{3}$/.test(b.yearBuilt) ||
    !(b.heatedArea > 0) ||
    b.additionCount !== b.additions.length
  )
    throw invalidSourceRecord;
  return b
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

function structure(b) {
  const sum = (pattern) => {
    const rows = b.additions.filter((a) => pattern.test(a.code))
    return rows.length ? rows.reduce((n, a) => n + a.area, 0) : null
  }
  const upper = sum(/^(FUS|STRY$)/)
  const basement = sum(/^FBM/)
  const unfinished = sum(/^(UBM|BSMT$)/)
  const data = {
    ...blanks(
      'architectural_style_type attachment_type exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators',
    ),
    number_of_stories:
      upper && Number(b.storyHeight) > 1 && Number(b.storyHeight) < 2 ? 2 : Number(b.storyHeight) || null,
    architectural_style_type: b.style === 'RANCH' ? 'Ranch' : null,
    foundation_type: { CRAWL: 'Crawl Space', SLAB: 'Slab on Grade' }[b.foundation] ?? null,
    exterior_wall_material_primary:
      { VINYL: 'Vinyl Siding', BRICK: 'Brick', STUCCO: 'Stucco', 'VINYL SIDING': 'Vinyl Siding' }[
        b.exterior
      ] ?? null,
    finished_upper_story_area: upper,
    finished_basement_area: basement,
    unfinished_basement_area: unfinished,
    unfinished_upper_story_area: sum(/^(UAT|UUS)/),
  }
  if (b.mainBodyFootprintArea + (upper || 0) + (basement || 0) === b.heatedArea)
    data.finished_base_area = b.mainBodyFootprintArea
  if (unfinished || basement)
    data.foundation_type =
      (unfinished || 0) + (basement || 0) === b.mainBodyFootprintArea ? 'Full Basement' : 'Partial Basement'
  return data
}

async function construction({ p, entity, link }) {
  const b = building(p)
  const done = Number(b.percentComplete) === 100
  if (!(Number(b.percentComplete) > 0 && Number(b.percentComplete) <= 100))
    throw Error('Invalid building progress')
  await entity('layout', {
    ...layout(b, 1, 'Building', done, false),
    heated_area_sq_ft: b.heatedArea,
    built_year: Number(b.yearBuilt),
  })
  await entity('structure', {
    ...structure(b),
    ...(done
      ? {}
      : { finished_base_area: null, finished_upper_story_area: null, finished_basement_area: null }),
    number_of_buildings:
      1 + p.miscImprovements.filter((m) => /^(?:STORAGE BLDG |GARAGE |BARN )/.test(m.item)).length,
  })
  await entity('utility', {
    ...blanks(
      'public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues',
    ),
    cooling_system_type: b.airConditioning === 'CENTRAL AC' ? 'CentralAir' : null,
    heating_system_type:
      { CENTRAL: 'Central', 'HEAT PUMP': 'HeatPump', BASEBOARD: 'Baseboard', 'FORCED AIR-DUCTED': 'Central' }[
        b.heating
      ] ?? null,
    plumbing_fixture_count: b.totalFixtures,
  })
  for (const type of ['layout', 'structure', 'utility']) await link('property_has_' + type, 'property', type)
  for (const type of ['structure', 'utility']) await link('layout_has_' + type, 'layout', type)
  return b
}
// Multiple owner history rows can refer to a single recorded deed.
function transfers(p) {
  const byDeed = new Map()
  function day(stamp) {
    if (!stamp || /^1899-12-30|^1900-01-01/.test(stamp)) return
    const value = stamp.slice(0, 10)
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value
    )
      throw invalidSourceRecord;
    return value
  }
  // Package amounts alone do not allocate consideration to this parcel.
  const multiple =
    /\b(?:MULTI[ -]?(?:PIN|PARCEL|TRACT)|MULTIPLE (?:PARCELS|TRACTS)|INCLUDES OTHER|OTHER PINS|SOLD WITH|COMBINED SALE|BULK SALE|PACKAGE OF|\d+ PARCELS)\b/.test(
      clean(JSON.stringify([p.notes, p.propertyDescription, p.deeds])),
    ) ||
    p.multiParcelSale ||
    p.parcelCount > 1 ||
    p.pinHistoryAsParent?.length
  // A subdivided parcel inherits deeds from before its creation. Only a
  // later deed can support a parcel-specific amount for the child.
  const created = p.pinHistoryAsChild?.filter(
    (v) => v.parcelType === 'Child' && v.reid === p.reid && v.pin?.replace(/-/g, '') === p.pin,
  )
  const cutoff = created?.length === 1 ? day(created[0].effectiveDate) : null
  for (const row of p.deeds) {
    if (/DEATH CERT|ANNEXATION|^ERROR$|DEED OF TRUST|PLAT|CORRECTION|SATISFACTION/.test(row.deedType))
      continue
    if (!/DEED|CONVEYANCE|TRANSFER/.test(row.deedType)) continue
    const date = day(row.deedDate)
    if (!date) continue
    if (row.salePrice != null && (!Number.isFinite(row.salePrice) || row.salePrice < 0))
      throw invalidSourceRecord;
    if ([row.book, row.page, row.documentNumber].some((v) => v != null && typeof v !== 'string'))
      throw invalidSourceRecord;
    const key = row.book && row.page ? row.book + '/' + row.page : String(row.deedPk)
    if (!byDeed.has(key)) byDeed.set(key, { date, owners: new Set(), row })
    const t = byDeed.get(key)
    if (t.date !== date || (t.price && row.salePrice > 0 && t.price !== row.salePrice))
      throw invalidSourceRecord;
    if (row.deedType !== t.row.deedType || row.documentNumber !== t.row.documentNumber)
      throw invalidSourceRecord;
    if (row.salePrice > 0) t.price = row.salePrice
    if (row.multiParcel || row.multiParcelSale || row.parcelCount > 1 || row.ownershipPercent !== '100')
      t.unallocated = true
    for (const name of (row.ownerName || '').split('/')) if (name.trim()) t.owners.add(clean(name))
  }
  for (const [stamp, price] of [
    [p.packageSaleDate, p.packageSalePrice],
    [p.landSaleDate, p.landSalePrice],
  ]) {
    const date = day(stamp)
    if (!date) continue
    const same = [...byDeed.values()].filter((t) => t.date === date)
    if (!same.length) byDeed.set(date, { date, row: {}, owners: new Set() })
    if (same.length === 1 && price > 0 && same[0].price && same[0].price !== price) same[0].unallocated = true
  }
  for (const t of byDeed.values()) {
    if (multiple || t.unallocated || (p.pinHistoryAsChild?.length && (!cutoff || t.date <= cutoff)))
      delete t.price
    if (
      t.row.book &&
      t.row.book === p.deedBook &&
      t.row.page === p.deedPage &&
      p.deedDate &&
      day(p.deedDate) !== t.date
    )
      throw invalidSourceRecord;
  }
  return Array.from(byDeed.values()).sort((a, b) =>
    a.date < b.date ? 1 : a.date > b.date ? -1 : a.row.seq - b.row.seq,
  )
}

async function ownership({ p, entity, link }) {
  const parties = new Map()
  async function party(raw, owner) {
    const key = clean(raw).replace(/, */g, ', ')
    if (parties.has(key)) return parties.get(key)
    if (!owner && /&|\b(?:ESTATE|HEIRS|ET AL|UNKNOWN|TRUSTEE)\b/.test(key)) return
    let type, value
    if (owner?.businessName || /\b(?:LLC|INC|COMPANY|CORP|TRUST|LTD|BANK)\b/.test(key)) {
      type = 'company'
      value = { name: owner?.businessName || key, sunbiz_document_number: null }
    } else {
      const m = /^([A-Z '-]+), *([A-Z'-]+)(?: ([A-Z '.-]+))?$/.exec(key)
      if (!owner && !m) return
      const first = owner ? owner.firstName : m[2]
      const last = owner ? owner.lastName : m[1]
      if (!first || !last) return
      type = 'person'
      value = {
        first_name: title(first),
        last_name: title(last),
        middle_name: title(owner ? owner.middleName : m[3]),
        suffix_name: { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[owner?.nameSuffix] || null,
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
  const m = /^(\d+[A-Z]?) (.+)$/.exec(clean(p.mailingAddress1))
  if (
    m &&
    !/^0+$/.test(m[1]) &&
    !/\b(?:UNKNOWN|UNASSIGNED|VACANT|NO ADDRESS|UNIT|APT|STE)\b|#/.test(m[2]) &&
    !p.mailingAddress2 &&
    !p.mailingAddress3 &&
    p.mailingAddressCity &&
    p.mailingAddressState &&
    /^\d{5}$/.test(p.mailingAddressZip)
  ) {
    const suffix = / (AVE|ST|DR|CT|RD|LN|CIR|PL|WAY|BLVD)$/.exec(m[2])
    const same =
      p.mailingAddress1 === p.propertyAddress1 &&
      p.mailingAddressState === 'NC' &&
      p.mailingAddressCity === p.physicalAddressCity &&
      p.mailingAddressZip === p.physicalAddressZip
    mail = await entity(
      'normalized_address',
      {
        street_number: m[1],
        street_name: suffix ? m[2].slice(0, suffix.index) : m[2],
        street_suffix_type: title(suffix?.[1]),
        street_pre_directional_text: null,
        street_post_directional_text: null,
        unit_identifier: null,
        route_number: null,
        city_name: clean(p.mailingAddressCity),
        ...(same ? { county_name: 'Randolph' } : {}),
        state_code: p.mailingAddressState,
        country_code: 'US',
        postal_code: p.mailingAddressZip,
        plus_four_postal_code: p.mailingAddressZipPlus || null,
      },
      'normalized_address_mail',
    )
  }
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
    if (r.book && r.page) {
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
          deed_type: kinds[r.deedType] || 'Miscellaneous',
          instrument_number: r.documentNumber || undefined,
        },
        'deed_' + i,
      )
      await link('sales_history_has_deed', sale, deed)
    }
    for (const raw of t.owners) {
      const who = await party(raw)
      if (who) await link('sales_history_has_' + who.type, sale, who.name)
    }
  }
}

async function spaces({ entity, link }, b) {
  let index = 1
  async function add(type, finished, exterior, area) {
    const data = layout(b, ++index, type, finished, exterior, area)
    const name = await entity('layout', data, 'layout_' + index)
    await link('layout_has_layout', 'layout', name)
    await link('property_has_layout', 'property', name)
  }
  for (const [type, count] of [
    ['Bedroom', b.bedrooms],
    ['Full Bathroom', b.bathFull],
    ['Half Bathroom / Powder Room', b.bathHalf],
  ])
    for (let j = 0; j < count; j++) await add(type, true, false)
  // The accessory schedule gives sizes and depreciation, not whether
  // garages, porches, sheds etc. have finished interiors. The schema
  // requires a boolean. Map only spaces with known finish and enclosure.
  for (const a of b.additions) {
    if (a.additionType === 'MAIN BODY UNFINISHED BASEMENT') await add('Basement', false, false, a.area)
  }
}

async function assessment({ p, entity, link }, b) {
  if (
    !/^20\d{2}$/.test(p.taxYear) ||
    ![p.totalPropertyValue, p.totalBuildingValueAssessed, p.totalLandValueAssessed].every(
      (n) => Number.isFinite(n) && n >= 0,
    ) ||
    p.totalPropertyValue !== p.totalBuildingValueAssessed + p.totalLandValueAssessed
  )
    throw Error('Incomplete assessment')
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
    ['Randolph', 'County'],
    [p.city, 'Municipal'],
    [p.fireDistrict, 'Fire District'],
  ]
  for (const name of p.specialDistrict?.split(',') || [])
    districts.push([name, / SCHOOL$/i.test(name) ? 'School District' : 'Special District'])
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
      lot_area_sqft: Math.round(p.acreage * 43560),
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
  let b
  if (p.buildings.length || p.sectionBuildings.length) {
    b = await construction(ctx)
    if (Number(b.percentComplete) === 100) await spaces(ctx, b)
  }
  await assessment(ctx, b)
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
