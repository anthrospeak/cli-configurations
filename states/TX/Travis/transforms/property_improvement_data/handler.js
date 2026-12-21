const api = 'https://data.austintexas.gov/resource/3syk-w9eu.json'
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

function address(line, city, zip, county, unit = null) {
  if (unit && /^(?:0+|UNKNOWN|NONE|NULL|NA|TBD|-+)$/i.test(unit)) throw invalidSourceRecord;
  const words = street(line).split(' ')
  const number = words.shift()
  const suffix = 'Dr St Ln Blvd Pl Way Trl Ave Ct Ter Loop Cir Rd Pkwy Cv Path Hwy Pass Run Sq Bnd Xing'
    .split(' ')
    .find((x) => x.toUpperCase() === words.at(-1))
  if (suffix) words.pop()
  const pre = words.length > 1 && /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : null
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !words.length ||
    !/[A-Z]/.test(words.join(' ')) ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|NOT ASSIGNED|NONE|TBD|UNADDRESSED|NO SITUS|N\/?A|NULL|NO ADDRESS|NOT AVAILABLE|UNAVAILABLE|UNNAMED|UNDETERMINED)\b/.test(
      clean(line + ' ' + (city ?? ''))
    ) ||
    (city != null && !/^[A-Z][A-Z '-]*$/.test(clean(city))) ||
    !/^(?!00000|99999)\d{5}(-\d{4})?$/.test(zip) ||
    /#|\b(?:APT|UNIT|STE|SUITE|BLDG|BUILDING|LOT|SPACE|PO BOX)\b/i.test(line)
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix ?? null,
    street_post_directional_text: null,
    route_number: null,
    unit_identifier: unit,
    city_name: clean(city) || null,
    state_code: 'TX',
    country_code: 'US',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    ...(county ? { county_name: county } : {}),
  }
}

function person(raw) {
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
  const last = parts.pop()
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

function day(timestamp) {
  if (timestamp == null) return null
  if (
    typeof timestamp !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T00:00:00\.000$/.test(timestamp) ||
    !Number.isFinite(Date.parse(timestamp + 'Z')) ||
    new Date(timestamp + 'Z').toISOString() !== timestamp + 'Z'
  )
    throw invalidSourceRecord;
  return timestamp.slice(0, 10)
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  const query = request?.multiValueQueryString
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    request?.url !== api ||
    request.method !== 'GET' ||
    Object.keys(query ?? {})
      .sort()
      .join() !== 'issue_date,permit_number,project_id'
  )
    throw invalidSourceRecord;
  const rows = JSON.parse(await readCapture('permit'))
  const p = rows?.[0]
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    !p ||
    Object.keys(query).some(
      (k) =>
        !Array.isArray(query[k]) || query[k].length !== 1 || typeof p[k] !== 'string' || query[k][0] !== p[k]
    ) ||
    !/^[1-9]\d*$/.test(p.project_id) ||
    !/^\d{4}-\d+ [A-Z]+$/.test(p.permit_number) ||
    !p.permittype ||
    !p.permit_number.endsWith(' ' + p.permittype) ||
    typeof p.tcad_id !== 'string' ||
    !/^(?!0{10}$|9{10}$)\d{10}$/.test(p.tcad_id) ||
    (p.link?.url &&
      (!/^https:\/\/abc\.austintexas\.gov\//.test(p.link.url) ||
        p.link.url.match(/[?&]t_selected_folderrsn=(\d+)(?:&|$)/i)?.[1] !== p.project_id))
  )
    throw invalidSourceRecord;
  if (
    !p.original_city ||
    p.original_state !== 'TX' ||
    !p.original_address1 ||
    p.original_address2 ||
    street(p.original_address1) !== street(p.permit_location)
  )
    throw invalidSourceRecord;
  const line = clean(p.original_address1)
  const secondary = line.match(/\s+(?:APT |UNIT |STE |SUITE |#\s*)([A-Z0-9-]+)$/)
  const situs = address(
    secondary ? line.slice(0, secondary.index) : line,
    p.original_city,
    p.original_zip,
    'Travis',
    secondary?.[1]
  )
  const issue = day(p.issue_date)
  const applied = day(p.applieddate)
  const closed = day(p.completed_date)
  if ((applied && applied > issue) || (closed && closed < issue))
    throw Error('Conflicting Austin permit dates')

  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const ref = 'source_http_request_permit'
  await writeJson(ref, request)
  await link('source_http_request_has_source_document', ref, input.capture_documents.permit)
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, ref)
  }

  await emit('normalized_address', situs)
  // Austin publishes the Travis geographic ID, distinct from TCAD's numeric PID.
  await emit('parcel', { parcel_identifier: p.tcad_id })
  const property = {
    parcel_identifier: p.tcad_id,
    property_type: situs.unit_identifier ? 'Unit' : 'LandParcel',
    property_legal_description_text: p.legal_description || null,
    subdivision: p.legal_description?.match(/^LOT \S+ (?:BLK \S+ )?(?:OLT \S+ DIV \S+ )?(.+)$/)?.[1] ?? null,
  }
  if (['Residential', 'Commercial'].includes(p.permit_class_mapped))
    property.property_usage_type = p.permit_class_mapped
  const home =
    p.permittype === 'BP' &&
    p.work_class === 'New' &&
    p.status_current === 'Final' &&
    p.permit_class_mapped === 'Residential' &&
    p.certificate_of_occupancy === 'Yes' &&
    /Single Family Houses|single.family (?:residence|home)/i.test([p.permit_class, p.description].join(' '))
  if (home && Number(p.housing_units) > 0) property.number_of_units = Number(p.housing_units)
  await emit('property', property)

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
    if (p.work_class === 'New' && p.permit_class_mapped === 'Commercial') type = 'CommercialConstruction'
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
    application_received_date: applied,
    permit_issue_date: issue,
    improvement_type: type ?? null,
    improvement_action: action,
    improvement_status: status ?? null,
    permit_close_date: closed,
    completion_date: null,
    contractor_type:
      trade === 'General Contractor'
        ? 'GeneralContractor'
        : /^(Plumbing|Mechanical|Electrical) Contractor$/.test(trade)
          ? 'Specialist'
          : null,
  }
  // completed_date denotes permit closure. statusdate can also change on expiry updates.
  const key = 'property_improvement'
  await emit(key, improvement)
  await link('property_has_property_improvement', 'property', key)
  await link('parcel_has_property_improvement', 'parcel', key)
  await link('property_improvement_has_address', key, 'normalized_address')
  if (p.link?.url) {
    await emit('file', {
      name: [p.permit_number, p.permit_type_desc].filter(Boolean).join(' '),
      original_url: p.link.url,
    })
    await link('property_improvement_has_file', key, 'file')
  }
  const company = p.contractor_company_name?.replace(/\s*(?:\(DO NOT USE\)|\(MAIN\)|\*MAIN\*)$/i, '').trim()
  if (company && !/^(?:N\/?A|UNKNOWN|NONE|OWNER|HOMEOWNER|SELF)$/i.test(company)) {
    await emit('company', { name: company, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', key, 'company')
    if (/^[2-9]\d{2}[2-9]\d{6}$/.test(p.contractor_phone)) {
      await emit('communication', { phone_number: '+1' + p.contractor_phone, email_address: null })
      await link('company_has_communication', 'company', 'communication')
    }
    const contact = person(p.contractor_full_name?.replace(/\.(?= )/g, ''))
    if (contact) {
      await emit('person', contact)
      await link('contractor_has_person', 'company', 'person')
    }
  }

  // Footage for a remodel or trade permit need not describe the whole building.
  if (home) {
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
      number_of_stories: Number(p.number_of_floors) > 0 ? Number(p.number_of_floors) : null,
    }
    await emit('structure', structure)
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
      size_square_feet: Number(p.total_new_add_sqft) > 0 ? Number(p.total_new_add_sqft) : null,
    }
    await emit('layout', layout)
    await link('property_improvement_has_structure', key, 'structure')
    await link('property_improvement_has_layout', key, 'layout')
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
