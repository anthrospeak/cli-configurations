const endpoint = 'https://data.ca.gov/api/3/action/datastore_search'
const resource = 'fe505d9b-8c36-42ba-ba30-08bc4f34e022'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
function day(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function query(date, key) {
  const filters = { CNTY_NAME: 'San Joaquin', JURIS_NAME: 'SAN JOAQUIN COUNTY', BP_ISSUE_DT1: date }
  if (key) {
    filters._id = Number(key.request_identifier)
    filters.JURS_TRACKING_ID = key.tracking_id
  }
  return {
    resource_id: [resource],
    filters: [JSON.stringify(filters)],
    limit: [key ? '2' : '1000'],
  }
}
function read(data, date) {
  const d = data.result
  if (
    data.success !== true ||
    d?.resource_id !== resource ||
    !Array.isArray(d.records) ||
    d.total !== d.records.length ||
    d.records.some(
      (r) =>
        r.CNTY_NAME !== 'San Joaquin' ||
        r.JURIS_NAME !== 'SAN JOAQUIN COUNTY' ||
        r.BP_ISSUE_DT1 !== date ||
        !Number.isSafeInteger(r._id) ||
        r._id <= 0,
    )
  )
    throw invalidSourceRecord;
  return d.records
}
// Require a single county-issued residential building permit. Ignore planning IDs,
// multi-permit totals and other jurisdictions' tracking-number conventions.
function identify(r) {
  if (
    r.NO_BUILDING_PERMITS !== 1 ||
    !/^(?:RES-(?:DWELLING|MFRHM|MULTIFAMILY)-)?BP-\d{7}$/.test(r.JURS_TRACKING_ID) ||
    !['SFD', 'SFA', 'ADU', '2 to 4', '5+', 'MH'].includes(r.UNIT_CAT)
  )
    return null
  if (
    !day(r.BP_ISSUE_DT1) ||
    !Number.isInteger(r.YEAR) ||
    Number(r.BP_ISSUE_DT1.slice(0, 4)) !== r.YEAR
  )
    return null
  if (r.CO_ISSUE_DT1 != null && (!day(r.CO_ISSUE_DT1) || r.CO_ISSUE_DT1 < r.BP_ISSUE_DT1))
    throw Error('Inconsistent occupancy date')
  return {
    request_identifier: String(r._id),
    tracking_id: r.JURS_TRACKING_ID,
    issued: r.BP_ISSUE_DT1,
  }
}
function street(text) {
  const match =
    /^([1-9]\d*[A-Z]?) (?:(N|E|S|W|NE|NW|SE|SW) )?([A-Z0-9.' -]+?) (AVE|ST|BLVD|DR|LN|CT|PL|WAY|TER|RD|CIR|PKWY|TRL|HWY)(?:,? (?:#\s*|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(text),
    )
  if (
    !match ||
    /^9{5,}$/.test(match[1]) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(match[3]) ||
    !/[A-Z]/.test(match[3]) ||
    /\b(?:UNIT|BLDG|APT|STE|SUITE|LOT|UNKNOWN|VACANT|UNASSIGNED|UNNAMED|NONE|NULL|TBD|NO ADDRESS|PRIVATE|UNK|BOX|REDACTED|VARIOUS|MULTIPLE|TEST|X+)\b/.test(
      match[3],
    ) ||
    /^(?:0+|UNKNOWN|TBD|NONE|NULL|X+)$/.test(match[5])
  )
    throw invalidSourceRecord;
  return {
    street_number: match[1],
    street_pre_directional_text: match[2] || null,
    street_name: match[3],
    street_suffix_type: match[4][0] + match[4].slice(1).toLowerCase(),
    street_post_directional_text: null,
    unit_identifier: match[5] || null,
  }
}
function site(r) {
  const std = /^(.+), ([A-Z][A-Z '-]*), CALIFORNIA, (9\d{4})(?:-(\d{4}))?$/.exec(
    clean(r.STD_ADDRESS),
  )

  if (
    !std ||
    /\b(?:NO CITY|UNKNOWN|NONE|NULL|TBD|UNASSIGNED|UNK|NA|VACANT|REDACTED|TEST|X+)\b/.test(
      std[2],
    ) ||
    !/^9[0-6]\d{3}$/.test(std[3])
  )
    throw Error('Invalid standardized address')
  const reference = street(std[1])
  // The reported street can include a locality and ZIP, or just the street.
  let reported = clean(r.STREET_ADDRESS).replace(/\./g, '')
  const state = /,? (?:CA|CALIFORNIA)(?: (\d{5})(?:-(\d{4}))?)?$/.exec(reported)
  if (state) {
    const local = reported.slice(0, state.index)
    if (
      !local.endsWith(' ' + std[2]) ||
      (state[1] && state[1] !== std[3]) ||
      (state[2] && state[2] !== '0000' && std[4] && state[2] !== std[4])
    )
      throw Error('Conflicting permit locality or ZIP')
    reported = local.slice(0, -std[2].length - 1).replace(/,$/, '')
  }
  const raw = street(
    reported.replace(
      /\b(ROAD|STREET|AVENUE|DRIVE|LANE|COURT|BOULEVARD|WAY|WY|AV|BL)$/,
      (k) =>
        ({
          ROAD: 'RD',
          STREET: 'ST',
          AVENUE: 'AVE',
          DRIVE: 'DR',
          LANE: 'LN',
          COURT: 'CT',
          BOULEVARD: 'BLVD',
          WAY: 'WAY',
          WY: 'WAY',
          AV: 'AVE',
          BL: 'BLVD',
        })[k],
    ),
  )
  if (JSON.stringify(raw) !== JSON.stringify(reference))
    throw Error('Reported and standardized permit site disagree')
  for (const value of [r.PROJECT_NAME, r.NOTES]) {
    for (const m of clean(value).matchAll(
      /\b(?:UNIT|APT|SUITE|STE)\s+#?\s*([A-Z0-9]+(?:-[A-Z0-9]+)*)\b/g,
    ))
      if (m[1] !== raw.unit_identifier) throw Error('Conflicting project unit')
  }
  if (
    r.APN != null &&
    r.APN !== '' &&
    (typeof r.APN !== 'string' || !/^(?!00000000)\d{8}$/.test(r.APN))
  )
    throw invalidSourceRecord;
  return {
    ...raw,
    city_name: std[2],
    county_name: 'San Joaquin',
    state_code: 'CA',
    country_code: 'US',
    postal_code: std[3],
    plus_four_postal_code: std[4] || (state?.[2] !== '0000' && state?.[2]) || null,
    route_number: null,
  }
}
function single(data, key) {
  const rows = read(data, key.issued)
  if (rows.length !== 1) throw invalidSourceRecord;
  const r = rows[0],
    actual = identify(r)
  if (!actual || Object.keys(actual).some((k) => actual[k] !== key[k]))
    throw Error('Building permit identity mismatch')
  return { r, address: site(r) }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const list = input.captures.captures
  const req = list[0]?.request,
    q = req?.multiValueQueryString
  if (
    list.length !== 1 ||
    list[0].name !== 'permit' ||
    req.url !== endpoint ||
    req.method !== 'GET' ||
    Object.keys(q).sort().join() !== 'filters,limit,resource_id'
  )
    throw invalidSourceRecord;
  const filters = JSON.parse(q.filters[0])
  const key = {
    request_identifier: String(filters._id),
    issued: filters.BP_ISSUE_DT1,
    tracking_id: filters.JURS_TRACKING_ID,
  }
  const expected = query(key.issued, key)
  if (
    input.captures.request_identifier !== key.request_identifier ||
    Object.keys(expected).some((k) => q[k]?.length !== 1 || q[k][0] !== expected[k][0])
  )
    throw invalidSourceRecord;
  const { r, address } = single(JSON.parse(await readCapture('permit')), key)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(name, data, type = name) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('normalized_address', address)
  // HCD's occupancy field can also mean other readiness, such as final inspection.
  // It supports a completed status but does not identify a particular closing event.
  const ready = r.CO_ISSUE_DT1 != null && r.NO_OTHER_FORMS_OF_READINESS === 1
  const permit = r.JURS_TRACKING_ID
  await emit('property_improvement', {
    permit_number: permit,
    permit_issue_date: r.BP_ISSUE_DT1,
    improvement_status: ready ? 'Completed' : 'Permitted',
    improvement_type: r.UNIT_CAT === 'MH' ? 'MobileHomeRV' : 'ResidentialConstruction',
    completion_date: null,
    contractor_type: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (r.APN) {
    await emit('parcel', { parcel_identifier: r.APN })
    await emit('property', {
      parcel_identifier: r.APN,
      property_type: 'LandParcel',
      property_legal_description_text: null,
      property_usage_type: 'Residential',
      ...(r.UNIT_CAT === 'SFD' ? { structure_form: 'SingleFamilyDetached' } : {}),
      ...(r.UNIT_CAT === 'MH' ? { structure_form: 'MobileHome' } : {}),
    })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    await link('property_has_property_improvement', 'property', 'property_improvement')
  }

  // These describe the permitted plan, not work verified as installed.
  const notes = clean(r.NOTES)
  if (r.UNIT_CAT === 'SFD' && /\bSFR WITH\b/.test(notes)) {
    const plan =
      /^(?:[A-Z0-9 -]+ PLAN [A-Z0-9 -]+? )?(?:([1-9]) STORY )?(\d{1,2}) BEDROOM \d+(?:\.\d+)? BATH SFR WITH (.+)$/.exec(
        notes,
      )
    if (plan && !/\b(?:ADU|EXISTING|OPTIONAL|SECOND UNIT|GUEST HOUSE)\b/.test(notes)) {
      if (plan[1]) {
        await emit('structure', {
          number_of_stories: Number(plan[1]),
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
        })
        await link('property_improvement_has_structure', 'property_improvement', 'structure')
      }
      // Property Improvement allows only one layout. Retain the complete room
      // breakdown in the plan text instead of selecting one arbitrary room.
      if (/\bROOF MOUNT SOLAR PV\b/.test(plan[3])) {
        await emit('utility', {
          solar_panel_type: 'Photovoltaic',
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
          solar_panel_type_other_description: null,
          smart_home_features: null,
          smart_home_features_other_description: null,
          hvac_unit_condition: null,
          hvac_unit_issues: null,
        })
        await link('property_improvement_has_utility', 'property_improvement', 'utility')
      }
    }
  }
  await emit('file', {
    name: 'San Joaquin County building permit ' + permit + ' in California HCD APR Table A2',
    document_type: 'BuildingPermit',
    original_url:
      endpoint +
      '?' +
      Object.keys(expected)
        .map((k) => k + '=' + encodeURIComponent(expected[k][0]))
        .join('&'),
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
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
