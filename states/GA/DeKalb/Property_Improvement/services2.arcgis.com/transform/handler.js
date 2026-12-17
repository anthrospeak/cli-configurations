const suffixes = {
  Road: 'Rd',
  Street: 'St',
  Court: 'Ct',
  Avenue: 'Ave',
  Circle: 'Cir',
  Drive: 'Dr',
  Boulevard: 'Blvd',
  Lane: 'Ln',
  Trail: 'Trl',
  Way: 'Way',
  Place: 'Pl',
  Terrace: 'Ter',
  Parkway: 'Pkwy',
  Highway: 'Hwy',
  Cove: 'Cv',
  Point: 'Pt',
  Bend: 'Bnd',
  Trace: 'Trce',
  Pass: 'Pass',
  Walk: 'Walk',
  Path: 'Path',
  Run: 'Run',
  Crossing: 'Xing',
  Square: 'Sq',
  Loop: 'Loop',
}
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function street(number, line, city, state, zip, plus) {
  const words = clean(line).split(' ')
  const dir = (s) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(s)
  const post = dir(words.at(-1)) ? words.pop() : null
  const suffix = Object.entries(suffixes).find(([a, b]) => [clean(a), clean(b)].includes(words.at(-1)))
  if (!suffix || !number || !city || !/^\d{5}$/.test(zip))
    throw Error('Incomplete address or unsupported suffix')
  words.pop()
  const pre = dir(words[0]) ? words.shift() : null
  if (!words.length || words.some(dir) || words.some((w) => /^(UNIT|APT|STE|SUITE|#)/.test(w)))
    throw Error('Ambiguous street or unit')
  return {
    street_number: String(number),
    street_name: words.join(' '),
    street_suffix_type: suffix[1],
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    city_name: clean(city),
    state_code: clean(state),
    country_code: 'US',
    postal_code: String(zip),
    plus_four_postal_code: /^\d{4}$/.test(plus) ? String(plus) : null,
    unit_identifier: null,
    route_number: null,
  }
}
function situs(a) {
  if (
    clean(a.UNIT_NO) ||
    clean(a.UNIT_TYPE) ||
    a.STATE !== 'GA' ||
    clean(a.SITEADDRESS).replace(/,/g, '') !==
      clean([a.ADDRESS_NUMBER, a.FULL_STREET_NAME, a.CITY, 'GA', a.ZIP].join(' '))
  )
    throw Error('Situs conflict or unsupported unit')
  return {
    ...street(a.ADDRESS_NUMBER, a.FULL_STREET_NAME, a.CITY, a.STATE, a.ZIP, a.ZIP_EXTENSION),
    county_name: 'DeKalb',
  }
}
function party(value, lastFirst = false) {
  const s = clean(value).replace(/\*$/, '')
  if (!s || s === 'OWNER AS CONTRACTOR') return
  if (
    /\b(LLC|L\.L\.C\.?|INC|CORP|LTD|CO|COMPANY|CORPORATION|BANK|ASSOCIATES|ENTERPRISES|PLUMBING|TRUST|LP)\b/.test(
      s,
    )
  )
    return ['company', { name: value.trim().replace(/\*$/, ''), sunbiz_document_number: null }]
  if (!/^[A-Z'-]+(?: [A-Z'-]+\.?){1,2}$/.test(s) || /\b(AND|OR|ET AL|JR|SR|II|III)\b/.test(s)) return
  const parts = s
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/\b[a-z]/g, (c) => c.toUpperCase())
    .split(' ')
  const last = lastFirst ? parts.shift() : parts.pop()
  return [
    'person',
    {
      first_name: parts.shift(),
      last_name: last,
      middle_name: parts.join(' ') || null,
      prefix_name: null,
      suffix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const requests = {}
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function entity(type, name, value, source) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
  }
  for (const c of input.captures.captures) {
    const key = c.name.startsWith('issue-') ? 'issue' : c.name
    if (requests[key]) throw Error('Duplicate source')
    requests[key] = c.request
    await writeJson('source_http_request_' + key, c.request)
    const doc = input.capture_documents?.[c.name]
    if (doc) await link('source_http_request_has_source_document', 'source_http_request_' + key, doc)
  }
  const id = /^PARCELID='(\d\d \d{3} \d\d \d{3})'$/.exec(
    requests.situs.multiValueQueryString.where[0],
  )?.[1]
  if (!id) throw Error('Missing parcel filter')
  async function rows(key, field) {
    const data = JSON.parse(await readCapture(key))
    if (
      !Array.isArray(data.features) ||
      data.error ||
      data.exceededTransferLimit ||
      data.features.some((f) => f.attributes[field] !== id) ||
      requests[key].multiValueQueryString.where[0] !== field + "='" + id + "'"
    )
      throw Error('Incomplete or conflicting ' + key)
    return data.features.map((f) => f.attributes)
  }
  const [a, ...others] = await rows('situs', 'PARCELID')
  if (!a || others.length) throw Error('Expected one DeKalb parcel')
  const address = situs(a)
  await entity('normalized_address', 'normalized_address', address, 'situs')
  await entity('parcel', 'parcel', { parcel_identifier: id }, 'situs')
  await entity(
    'property',
    'property',
    {
      parcel_identifier: id,
      property_type: 'LandParcel',
      property_legal_description_text: a.PRPRTYDSCRP || null,
    },
    'situs',
  )
  const permits = (await rows('permits', 'Parcel_ID')).sort(
    (a, b) => b.Issue_Date - a.Issue_Date || b.APNO - a.APNO,
  )
  const expected = clean(
    [
      address.street_number,
      address.street_pre_directional_text,
      address.street_name,
      address.street_suffix_type,
      address.street_post_directional_text,
      address.city_name,
      'GA',
      address.postal_code,
    ]
      .filter(Boolean)
      .join(' '),
  )
  const seen = new Set()
  for (const [i, r] of permits.entries()) {
    for (const loc of [r.Address, r.Site_Property].filter(Boolean)) {
      const line = clean(loc).replace(/,/g, '').replace(/-$/, '')
      if (line !== expected && line !== clean(a.SITEADDRESS).replace(/,/g, ''))
        throw Error('Permit situs or unit mismatch')
    }
    if (!r.Address || !r.APNO || seen.has(r.APNO)) throw Error('Ambiguous permit')
    seen.add(r.APNO)
    const action = {
      'D-REP': 'Repair',
      'D-ADD': 'Addition',
      'D-DEM': 'Remove',
      'D-ALT': 'Alteration',
      'D-NEW': 'New',
    }[r.Work_Type]
    const trade = { 'D-ELEC': 'Electrical', 'D-HVAC': 'MechanicalHVAC', 'D-PLUMB': 'Plumbing' }[
      r.Ap_Type
    ]
    const kind =
      trade ||
      {
        Remove: 'Demolition',
        Addition: 'BuildingAddition',
        New: r.Property_Type === 'Residential' ? 'ResidentialConstruction' : null,
      }[action] ||
      'GeneralBuilding'
    const owner = r.Contr_Name === 'OWNER AS CONTRACTOR'
    const name = 'property_improvement_' + i
    await entity(
      'property_improvement',
      name,
      {
        permit_number: String(r.APNO),
        permit_issue_date: r.Issue_Date ? new Date(r.Issue_Date).toISOString().slice(0, 10) : null,
        improvement_type: kind,
        improvement_action: action || null,
        improvement_status:
          {
            Complete: 'Completed',
            Inspections: 'InProgress',
            'Issue Permit': 'Permitted',
            Cancelled: 'Cancelled',
          }[r.Application_Milestone] || null,
        completion_date: null,
        contractor_type: null,
        is_owner_builder: owner ? true : null,
      },
      'permits',
    )
    await link('property_has_property_improvement', 'property', name)
    // The schema permits one direct address and parcel edge. All permits link to this property.
    if (!i) {
      await link('property_improvement_has_address', name, 'normalized_address')
      await link('parcel_has_property_improvement', 'parcel', name)
    }
    const contractor = party(r.Contr_Name)
    if (contractor?.[0] === 'company') {
      const ref = 'company_contractor_' + i
      await entity('company', ref, contractor[1], 'permits')
      await link('property_improvement_has_contractor', name, ref)
    }
  }
  if (!permits.length) throw Error('No permit history')
  // Use the recorded building type. Permit work areas are not dwelling floor areas.
  const detached = permits.findIndex(
    (p) => p.Structure_Type === 'Single Family Detached' && p.Work_Type !== 'D-DEM',
  )
  if (detached >= 0) {
    await entity(
      'structure',
      'structure',
      {
        architectural_style_type: null,
        attachment_type: 'Detached',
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
      },
      'permits',
    )
    await link('property_improvement_has_structure', 'property_improvement_' + detached, 'structure')
  }
}
