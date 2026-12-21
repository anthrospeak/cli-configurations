const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const validPin = (id) => typeof id === 'string' && /^(?!0{15})\d{15}$/.test(id)
const missing =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|NONE|NULL|NA|TBD|VACANT|UNNAMED|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|PO BOX|P O BOX)\b/
const suffixes =
  'Rd St Ln Ct Hl Pl Cir Ave Dr Hwy Trl Blvd Pkwy Ter Way Run Path Loop Walk Hls Xing Rdg Aly Sq Pt Ext Cv Crk Mt Mtn Bnd Hts Vw Grv Plz Knl Mdw Trce Br Gln Spgs Lk Frk Park Ldg Vly'.split(
    ' ',
  )
function address(street, city, zip, unit) {
  const line = clean(street)
  const match = /^(.+?) (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const secondary = clean(unit).replace(/^#/, '')
  const u = match?.[2] || secondary
  const words = (match?.[1] || line).split(' ')
  const number = words.shift()
  const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) && words.length > 2 ? words.shift() : null
  const post = dir.test(words[words.length - 1]) ? words.pop() : null
  const end = words.pop()
  const suffix = suffixes.find((x) => clean(x) === end)
  const name = words.join(' ')
  if (
    !/^(?!0+[A-Z]?$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    missing.test(line) ||
    /\b(?:UNIT|STE|APT|SUITE|AND|OR)\b/.test(name) ||
    (secondary && secondary !== u) ||
    (u && (!/^(?!0+$)[A-Z0-9-]+$/.test(u) || missing.test(u))) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(clean(city)) || missing.test(clean(city)) || clean(city) === 'BUNCOMBE')) ||
    (zip && !/^28\d{3}(?:-?\d{4})?$/.test(String(zip)))
  )
    throw invalidSourceRecord;
  const plus = String(zip || '')
    .replace('-', '')
    .slice(5)
  return {
    country_code: 'US',
    county_name: 'Buncombe',
    state_code: 'NC',
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: u || null,
    route_number: null,
    city_name: clean(city) || null,
    postal_code: zip ? String(zip).slice(0, 5) : null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
// Buncombe County Comprehensive Plan, Phase 2. This historical layer is not a live permit feed.
const endpoint =
  'https://services6.arcgis.com/VLA0ImJ33zhtGEaP/arcgis/rest/services/Consultant_Data_Phase_2/FeatureServer/15/query'
function day(value) {
  if (
    typeof value !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    !new Date(value).toISOString().startsWith(value)
  )
    throw invalidSourceRecord;
  return value
}
function calendar(value) {
  if (!Number.isSafeInteger(value)) throw Error('Invalid permit timestamp')
  return day(new Date(value).toISOString().slice(0, 10))
}
function identity(a) {
  if (!Number.isSafeInteger(a.OBJECTID) || a.OBJECTID < 1 || !/^BLD\d{4}-\d+$/.test(a.permit_number))
    throw Error('Invalid permit identity')
  return {
    request_identifier: a.permit_number,
    object_id: String(a.OBJECTID),
    issue_date: calendar(a.issue_date),
  }
}
function filter(row) {
  if (
    typeof row.request_identifier !== 'string' ||
    !/^BLD\d{4}-\d+$/.test(row.request_identifier) ||
    typeof row.object_id !== 'string' ||
    !/^\d+$/.test(row.object_id)
  )
    throw invalidSourceRecord;
  day(row.issue_date)
  return "permit_number='" + row.request_identifier + "'"
}
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((x) => x.attributes)
}
function detail(data, row) {
  const items = features(data)
  if (items.length !== 1) throw Error('Missing or duplicate permit')
  const a = items[0],
    found = identity(a)
  if (
    Object.keys(found).some((k) => found[k] !== row[k]) ||
    clean(a.exclude) ||
    !validPin(a.parcel_15) ||
    !/^\d{14,15}$/.test(a.parcel_number) ||
    String(a.parcel_number).padStart(15, '0') !== a.parcel_15 ||
    !clean(a.city) ||
    !a.zip ||
    !clean(a.permit_type)
  )
    throw invalidSourceRecord;
  const site = address(a.situs_address, a.city, a.zip)
  const received = a.received_date == null ? null : calendar(a.received_date)
  if (received && received > row.issue_date) throw invalidSourceRecord;
  return { a, site, received }
}
async function output({ input, writeJson, writeRelationship }, primary) {
  const requests = {}
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  const key = (n) => 'source_http_request_' + n.replace(/-/g, '_')
  for (const { name, request } of input.captures.captures) {
    if (!input.capture_documents[name] || requests[name] || request.method !== 'GET')
      throw Error('Invalid or duplicate source capture')
    requests[name] = request
    await writeJson(key(name), request)
    await link('source_http_request_has_source_document', key(name), input.capture_documents[name])
  }
  async function put(type, data, name = type, source = primary) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }
  return { link, requests, put, key }
}
async function mapPreparedRecord(helpers) {
  const { input, readCapture } = helpers
  const captures = input.captures.captures
  const name = captures[0]?.name
  const m = /^permit-(\d+)-(\d{4}-\d\d-\d\d)$/.exec(name)
  const row = { request_identifier: input.captures.request_identifier, object_id: m?.[1], issue_date: m?.[2] }
  const { put, requests, link } = await output(helpers, name)
  const req = requests[name],
    q = req?.multiValueQueryString
  if (captures.length !== 1 || req?.url !== endpoint || q?.where?.length !== 1 || q.where[0] !== filter(row))
    throw invalidSourceRecord;
  const { a, site, received } = detail(JSON.parse(await readCapture(name)), row)
  const status = clean(a.app_status),
    type = clean(a.permit_type)
  const classification = [
    [/ADDITION/, 'BuildingAddition'],
    [/DEMOLITION/, 'Demolition'],
    [/RESIDENTIAL/, 'ResidentialConstruction'],
    [/COMMERCIAL/, 'CommercialConstruction'],
  ].find(([pattern]) => pattern.test(type))?.[1]
  if (!classification) throw Error('Unsupported permit type')
  const action =
    [
      [/ADDITION/, 'Addition'],
      [/NEW CONSTRUCTION/, 'New'],
      [/RENOVATION|UPFIT/, 'Alteration'],
      [/DEMOLITION/, 'Remove'],
      [/REPAIR/, 'Repair'],
    ].find(([pattern]) => pattern.test(type))?.[1] || null
  const improvement_status = ['CO ISSUED', 'COC ISSUED', 'COMPLETED', 'FINALED'].includes(status)
    ? 'Completed'
    : ['PERMIT EXTENDED', 'PERMIT ISSUED', 'ISSUED'].includes(status)
      ? 'Permitted'
      : /CANCELLED|VOID/.test(status)
        ? 'Cancelled'
        : null
  const target = 'property_improvement'
  await put(target, {
    permit_number: a.permit_number,
    permit_issue_date: row.issue_date,
    application_received_date: received,
    improvement_type: classification,
    improvement_action: action,
    improvement_status,
    contractor_type: null,
    completion_date: null,
  })
  await put('normalized_address', site)
  await link('property_improvement_has_address', target, 'normalized_address')
  await put('parcel', { parcel_identifier: a.parcel_15 })
  await link('parcel_has_property_improvement', 'parcel', target)
  await put('file', {
    name: 'Buncombe County permit ' + a.permit_number,
    document_type: 'BuildingPermit',
    original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
  })
  await link('property_improvement_has_file', target, 'file')
  const water = clean(a.water_source),
    sewer = clean(a.sewer_type)
  const water_source_type =
    water === 'PUBLIC WATER'
      ? 'Public'
      : water === 'PRIVATE WELL' && !/CITY WATER|PUBLIC WATER/i.test(a.detailed_description)
        ? 'Well'
        : null
  const sewer_type = /SEPTIC/.test(sewer)
    ? 'Septic'
    : ['MSD', 'PUBLIC SEWER'].includes(sewer)
      ? 'Public'
      : null
  const public_utility_type =
    clean(a.electric_utility) && !missing.test(clean(a.electric_utility)) ? 'ElectricityAvailable' : null
  if (water_source_type || sewer_type || public_utility_type) {
    await put('utility', {
      cooling_system_type: null,
      heating_system_type: null,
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
      water_source_type,
      sewer_type,
      public_utility_type,
    })
    await link('property_improvement_has_utility', target, 'utility')
  }
  const foundation_type = {
    CRAWLSPACE: 'Crawl Space',
    'SLAB ON GRADE': 'Slab on Grade',
    'FULL BASEMENT': 'Full Basement',
    'PARTIAL BASEMENT': 'Partial Basement',
  }[clean(a.foundation)]
  if (foundation_type) {
    await put('structure', {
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
      foundation_type,
    })
    await link('property_improvement_has_structure', target, 'structure')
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
