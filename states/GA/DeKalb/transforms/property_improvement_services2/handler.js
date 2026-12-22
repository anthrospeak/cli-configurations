const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const suffixes =
  'Rd St Ct Ave Cir Dr Blvd Ln Trl Way Pl Ter Pkwy Hwy Cv Pt Bnd Trce Pass Walk Path Run Xing Sq Loop Gln Plz Ests Rdg'.split(
    ' ',
  )
function street(line, city, state, postal, unit) {
  const match = /^([1-9]\d*) (.+)$/.exec(line)
  const zip = /^([0-9]{5})(?:-(\d{4}))?$/.exec(postal)
  const bad =
    /^(?:NONE|N\/?A|NO ADDRESS|NULL|UNKNOWN|UNASSIGNED|UNNAMED|UNINCORPORATED|TBD|VACANT|NOT AVAILABLE|NO NAME|NOT ASSIGNED|UNDEFINED|TBA|NO STREET|NOT FOUND|NOT APPLICABLE)$/i
  if (
    !match ||
    !zip ||
    /^(00000|99999)$/.test(zip[1]) ||
    !/^[A-Z][A-Z '\-]*$/.test(city) ||
    bad.test(city) ||
    (unit && (bad.test(unit) || !/^[A-Z0-9-]+$/.test(unit)))
  )
    throw invalidSourceRecord;
  const tokens = match[2].split(' ')
  const dir = (x) => /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(x)
  const post = dir(tokens.at(-1)) ? tokens.pop() : null
  const suffix = suffixes.find((s) => s.toUpperCase() === tokens.at(-1))
  if (!suffix) throw invalidSourceRecord
  tokens.pop()
  const pre = dir(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    tokens.some(dir) ||
    /\b(?:APT|UNIT|STE|SUITE|RM|BLDG|FLOOR|PO BOX)\b|#/.test(name)
  )
    throw invalidSourceRecord;
  return {
    street_number: match[1],
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    city_name: city,
    state_code: state,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
    route_number: null,
    country_code: 'US',
  }
}
function situs(value) {
  const match =
    /^(.+?)(?: (?:APT|STE|SUITE|UNIT|RM|#)\s*([A-Z0-9-]+))?, ([A-Z '\-]+), GA (\d{5}(?:-\d{4})?)$/.exec(
      clean(value).toUpperCase().replace(/(, GA \d{5})-$/, '$1'),
    )
  if (!match) throw invalidSourceRecord
  return { ...street(match[1], match[3], 'GA', match[4], match[2]), county_name: 'DeKalb' }
}

function permitAddress(r) {
  // Address sometimes drops the last ZIP digit. Site_Property retains it.
  const short = clean(r.Address).toUpperCase()
  const full = clean(r.Site_Property).toUpperCase()
  const address = situs(full)
  if (/, GA (?:\d{4}|\d{5}-\d{3})$/.test(short) && full.slice(0, -1) === short)
    return address
  if (JSON.stringify(situs(short)) !== JSON.stringify(address)) throw invalidSourceRecord
  return address
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const [capture, ...others] = input.captures.captures
  const req = capture?.request
  if (
    others.length ||
    capture?.name !== 'permit' ||
    req.method !== 'GET' ||
    req.url !==
      'https://services2.arcgis.com/IxVN2oUE9EYLSnPE/arcgis/rest/services/Building_Permits_2017_2020/FeatureServer/0/query'
  )
    throw invalidSourceRecord;
  const where = req.multiValueQueryString.where
  const match =
    /^OBJECTID = ([1-9]\d*) AND APNO = ([1-9]\d*) AND Issue_Date >= DATE '(\d{4}-\d\d-\d\d)' AND Issue_Date < DATE '(\d{4}-\d\d-\d\d)'$/.exec(
      where[0],
    )
  const body = JSON.parse(await readCapture('permit'))
  if (
    !match ||
    where.length !== 1 ||
    body.error ||
    body.exceededTransferLimit ||
    body.features?.length !== 1
  )
    throw invalidSourceRecord;
  const r = body.features[0].attributes
  if (
    !Number.isSafeInteger(r.OBJECTID) ||
    !Number.isSafeInteger(r.APNO) ||
    !Number.isSafeInteger(r.Issue_Date) ||
    String(r.OBJECTID) !== match[1] ||
    String(r.APNO) !== match[2] ||
    new Date(r.Issue_Date).toISOString().slice(0, 10) !== match[3] ||
    new Date(r.Issue_Date + 86400000).toISOString().slice(0, 10) !== match[4] ||
    String(r.Year) !== match[3].slice(0, 4)
  )
    throw invalidSourceRecord;
  const address = permitAddress(r)
  const id = r.Parcel_ID
  if (typeof id !== 'string' || !/^\d{2} \d{3} \d{2} \d{3}$/.test(id) || !/[1-9]/.test(id))
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function entity(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request_permit')
  }
  await writeJson('source_http_request_permit', req)
  if (input.capture_documents?.permit)
    await link(
      'source_http_request_has_source_document',
      'source_http_request_permit',
      input.capture_documents.permit,
    )
  await entity('normalized_address', address)
  await entity('parcel', { parcel_identifier: id })
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const work = clean(r.Work_Type),
    ap = clean(r.Ap_Type)
  const detached = clean(r.Structure_Type) === 'Single Family Detached' && work !== 'D-DEM'
  if (detached) property.structure_form = 'SingleFamilyDetached'
  if (clean(r.Property_Type) === 'Residential') property.property_usage_type = 'Residential'
  await entity('property', property)
  const action =
    {
      'D-REP': 'Repair',
      'D-ADD': 'Addition',
      'D-DEM': 'Remove',
      'D-ALT': 'Alteration',
      'D-NEW': 'New',
    }[work] || null
  const trade = { 'D-ELEC': 'Electrical', 'D-HVAC': 'MechanicalHVAC', 'D-PLUMB': 'Plumbing' }[ap]
  const kind =
    trade ||
    {
      Remove: 'Demolition',
      Addition: 'BuildingAddition',
      New: clean(r.Property_Type) === 'Residential' ? 'ResidentialConstruction' : null,
    }[action] ||
    (['D-STRUCT', 'D-MISC', 'D-WHITEBOX'].includes(ap) ? 'GeneralBuilding' : null)
  if (!kind) throw Error('Unclassified permit type')
  const status =
    {
      Complete: 'Completed',
      Completed: 'Completed',
      Inspections: 'InProgress',
      'Issue Permit': 'Permitted',
      Cancelled: 'Cancelled',
      Canceled: 'Cancelled',
    }[clean(r.Application_Milestone)] || null
  const contractor = clean(r.Contr_Name).replace(/\*$/, '')
  const owner = contractor === 'OWNER AS CONTRACTOR'
  const business =
    /\b(?:LLC|L\.L\.C|INC|CORP|LTD|CO|COMPANY|CORPORATION|ASSOCIATES|ENTERPRISES|PLUMBING|LP)\b/i.test(
      contractor,
    )
  const name = 'property_improvement'
  await entity(name, {
    permit_number: String(r.APNO),
    permit_issue_date: new Date(r.Issue_Date).toISOString().slice(0, 10),
    improvement_action: action,
    improvement_type: kind,
    improvement_status: status,
    completion_date: null,
    contractor_type: null,
    is_owner_builder: owner ? true : null,
  })
  await link('property_has_property_improvement', 'property', name)
  await link('parcel_has_property_improvement', 'parcel', name)
  await link('property_improvement_has_address', name, 'normalized_address')
  if (business) {
    await entity('company', { name: contractor, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', name, 'company')
  }
  const original_url =
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&')
  await entity('file', { name: 'DeKalb County permit ' + r.APNO, original_url })
  await link('property_improvement_has_file', name, 'file')
  if (detached) {
    await entity('structure', {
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
    })
    await link('property_improvement_has_structure', name, 'structure')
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
