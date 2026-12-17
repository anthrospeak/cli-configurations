const api = 'https://prod-container.trueprodigyapi.com/public/property/'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const street = (value) =>
  clean(value).replace(
    /\b(DRIVE|LANE|STREET|ROAD|COURT|AVENUE|BOULEVARD|TRAIL)$/,
    (word) =>
      ({
        DRIVE: 'DR',
        LANE: 'LN',
        STREET: 'ST',
        ROAD: 'RD',
        COURT: 'CT',
        AVENUE: 'AVE',
        BOULEVARD: 'BLVD',
        TRAIL: 'TRL',
      })[word]
  )

function address(line, city, zip, county) {
  const words = street(line).split(' ')
  const number = words.shift()
  const suffix = 'Dr St Ln Blvd Pl Way Trl Ave Ct Ter Loop Cir Rd Pkwy Cv Path Hwy Pass Run Sq Bnd Xing'
    .split(' ')
    .find((x) => x.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const pre = words.length > 1 && /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : null
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !words.length ||
    !/^[A-Z '-]+$/.test(clean(city)) ||
    !/^\d{5}(-\d{4})?$/.test(zip) ||
    /#|\b(?:APT|UNIT|STE)\b/.test(line)
  )
    throw Error('Unresolved street or unit')
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix ?? null,
    street_post_directional_text: null,
    route_number: null,
    unit_identifier: null,
    city_name: clean(city),
    state_code: 'TX',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    ...(county ? { county_name: county } : {}),
  }
}

function person(raw, surnameFirst) {
  const parts = clean(raw).split(' ')
  if (
    parts.length < 2 ||
    parts.length > 4 ||
    parts.some((x) => !/^[A-Z]+$/.test(x)) ||
    /\b(?:INC|LLC|TRUST|BANK|LTD|COMPANY|MORTGAGE|CORP|UNKNOWN|CONFIDENTIAL|ET AL|JR|SR|III|II|LP|AND)\b/.test(
      clean(raw)
    )
  )
    return null
  const title = (x) => x[0] + x.slice(1).toLowerCase()
  const last = surnameFirst ? parts.shift() : parts.pop()
  return {
    first_name: title(parts.shift()),
    last_name: title(last),
    middle_name: parts.map(title).join(' ') || null,
    birth_date: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = (key) => captures.find((x) => x.name === key)?.request
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const sources = new Set()
  async function evidence(key, type, entity = type) {
    const ref = 'source_http_request_' + key.replace(/-/g, '_')
    if (!sources.has(key)) {
      await writeJson(ref, request(key))
      await link('source_http_request_has_source_document', ref, input.capture_documents[key])
      sources.add(key)
    }
    await link(type + '_has_source_http_request', entity, ref)
  }
  const query = request('roll')
  const id = query?.json?.pid?.value
  const roll = JSON.parse(await readCapture('roll'))
  if (
    query?.url !== api + 'search' ||
    query.json?.pid?.operator !== '=' ||
    typeof id !== 'string' ||
    !/^\d+$/.test(id) ||
    (input.parcel && input.parcel.parcel_identifier !== id) ||
    roll.results.length !== Number(roll.totalProperty.propertyCount) ||
    roll.results.some((x) => String(x.pid) !== id || x.webSuppression || x.confidential)
  )
    throw Error('TCAD record does not match parcel')
  const years = roll.results
    .filter((x) => x.valueReady === 1 && x.active === 'Yes')
    .sort((a, b) => b.pYear - a.pYear)
  const site = years[0]
  if (
    !site ||
    !site.streetPrimary ||
    site.primarySitus !== 1 ||
    site.state !== 'TX' ||
    !site.geoID ||
    new Set(years.map((x) => x.pYear)).size !== years.length ||
    years.some(
      (x) =>
        x.geoID !== site.geoID ||
        x.streetPrimary !== site.streetPrimary ||
        x.streetSecondary ||
        x.condoUnit ||
        x.zip !== site.zip ||
        (x.city && site.city && x.city !== site.city)
    )
  )
    throw Error('Conflicting TCAD history or unsupported unit')
  const permitRows = request('permits') ? JSON.parse(await readCapture('permits')) : []
  if (
    request('permits') &&
    (request('permits').url !== 'https://data.austintexas.gov/resource/3syk-w9eu.json' ||
      request('permits').multiValueQueryString.tcad_id[0] !== site.geoID)
  )
    throw Error('Wrong permit query')
  // Multiple storefronts may share a geographic ID. Both the modern
  // address and the permit location must identify the same street. Older
  // Austin exports right-pad the street before a letter and 00000.
  if (permitRows.some((p) => p.tcad_id !== site.geoID)) throw Error('Austin permit geographic ID mismatch')
  const permits = permitRows.filter((p) => street(p.original_address1) === street(site.streetPrimary))
  const city = site.city || permits[0]?.original_city
  if (
    (permitRows.length && !permits.length) ||
    permits.some(
      (p) =>
        street(p.permit_location?.replace(/\s{5,}[A-Z]\s+00000$/, '')) !== street(site.streetPrimary) ||
        clean(p.original_city) !== clean(city) ||
        p.original_state !== 'TX' ||
        p.original_zip !== site.zip
    )
  )
    throw Error('Austin permit situs conflict')
  const situs = address(site.streetPrimary, city, site.zip, 'Travis')
  await writeJson('normalized_address', situs)
  await evidence('roll', 'normalized_address')
  if (permits.length) await evidence('permits', 'normalized_address')
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: site.legalDescription || null,
    zoning: site.zoning || null,
    subdivision: site.legalDescription?.match(/^LOT \S+ (?:BLK \S+ )?(?:OLT \S+ DIV \S+ )?(.+)$/)?.[1] ?? null,
  }
  const homes = permits.filter(
    (p) =>
      p.permittype === 'BP' &&
      p.work_class === 'New' &&
      p.status_current === 'Final' &&
      p.permit_class_mapped === 'Residential'
  )
  const home = homes.length === 1 ? homes[0] : null
  if (home || permits.some((p) => p.permittype === 'BP' && /single.family residence/i.test(p.description)))
    property.property_usage_type = 'Residential'
  if (home && Number(home.housing_units) > 0) property.number_of_units = Number(home.housing_units)
  await writeJson('property', property)
  await evidence('roll', 'property')
  if (permits.length) await evidence('permits', 'property')

  const seen = new Set()
  const companies = new Map()
  const contacts = new Set()
  for (const [index, p] of permits.entries()) {
    if (!p.permit_number || seen.has(p.permit_number)) throw Error('Missing or duplicate Austin permit')
    seen.add(p.permit_number)
    const key = 'property_improvement_' + index
    let type = { EP: 'Electrical', PP: 'Plumbing', MP: 'MechanicalHVAC', DS: 'DrivewayPermit' }[p.permittype]
    const description = p.description || ''
    let action =
      {
        New: 'New',
        'Addition and Remodel': 'Addition',
        Addition: 'Addition',
        Demolition: 'Remove',
        'Change Out': 'Replacement',
        Remodel: 'Alteration',
        Repair: 'Repair',
      }[p.work_class] ?? null
    if (p.permittype === 'BP') {
      type =
        p.work_class === 'Demolition'
          ? 'Demolition'
          : action === 'Addition'
            ? 'BuildingAddition'
            : p.work_class === 'New' && p.permit_class_mapped === 'Residential'
              ? 'ResidentialConstruction'
              : 'GeneralBuilding'
      if (/^replace windows/i.test(description)) {
        type = 'ExteriorOpeningsAndFinishes'
        action = 'Replacement'
      }
      if (/^repair\b/i.test(description)) action = 'Repair'
    }
    if (p.work_class === 'Irrigation') type = 'LandscapeIrrigation'
    if (/install new solar/i.test(description)) type = 'Solar'
    const trade = p.contractor_trade
    const status = { Final: 'Completed', Active: 'Permitted', Cancelled: 'Cancelled', Withdrawn: 'Cancelled' }[
      p.status_current
    ]
    const improvement = {
      permit_number: p.permit_number,
      application_received_date: p.applieddate?.slice(0, 10) ?? null,
      permit_issue_date: p.issue_date?.slice(0, 10) ?? null,
      improvement_type: type ?? null,
      improvement_action: action,
      improvement_status: status ?? null,
      completion_date: null,
      contractor_type:
        trade === 'General Contractor'
          ? 'GeneralContractor'
          : /^(Plumbing|Mechanical|Electrical) Contractor$/.test(trade)
            ? 'Specialist'
            : null,
    }
    // Status transitions are not construction or final inspection dates.
    if (p.status_current === 'Final' && p.statusdate) improvement.permit_close_date = p.statusdate.slice(0, 10)
    await writeJson(key, improvement)
    await link('property_has_property_improvement', 'property', key)
    await evidence('permits', 'property_improvement', key)
    // The group has one address edge and an array of improvements for this property.
    if (!index) await link('property_improvement_has_address', key, 'normalized_address')
    if (p.link?.url) {
      const file = 'file_permit_' + index
      await writeJson(file, { name: p.permit_number + ' ' + p.permit_type_desc, original_url: p.link.url })
      await link('property_improvement_has_file', key, file)
      await evidence('permits', 'file', file)
    }
    const company = p.contractor_company_name?.replace(/\s*(?:\(DO NOT USE\)|\(MAIN\)|\*MAIN\*)$/i, '').trim()
    if (company) {
      const contractor = companies.get(company) || 'company_' + index
      if (!companies.has(company)) {
        companies.set(company, contractor)
        await writeJson(contractor, { name: company, sunbiz_document_number: null })
        await evidence('permits', 'company', contractor)
      }
      await link('property_improvement_has_contractor', key, contractor)
      const phone = p.contractor_phone
      if (/^\d{10}$/.test(phone) && !contacts.has(contractor + phone)) {
        contacts.add(contractor + phone)
        const key = 'communication_' + index
        await writeJson(key, { phone_number: '+1' + phone, email_address: null })
        await link('company_has_communication', contractor, key)
        await evidence('permits', 'communication', key)
      }
      const contact = person(p.contractor_full_name?.replace(/\.(?= )/g, ''), false)
      const signature = contractor + JSON.stringify(contact)
      if (contact && !contacts.has(signature)) {
        contacts.add(signature)
        const key = 'person_' + index
        await writeJson(key, contact)
        await link('contractor_has_person', contractor, key)
        await evidence('permits', 'person', key)
      }
    }
  }
  if (!seen.size) throw Error('No verified Austin permit')

  // Only the final new-building permit describes the whole home. Trade
  // permits often repeat the same footage, and additions cover just part.
  if (home && home.certificate_of_occupancy === 'Yes') {
    const buildingPermit = 'property_improvement_' + permits.indexOf(home)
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
      number_of_stories: Number(home.number_of_floors) > 0 ? Number(home.number_of_floors) : null,
    }
    await writeJson('structure', structure)
    await evidence('permits', 'structure')
    const layout = {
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
      size_square_feet: Number(home.total_new_add_sqft) > 0 ? Number(home.total_new_add_sqft) : null,
    }
    await writeJson('layout', layout)
    await evidence('permits', 'layout')
    await link('property_improvement_has_structure', buildingPermit, 'structure')
    await link('property_improvement_has_layout', buildingPermit, 'layout')
  }
}
