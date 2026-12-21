// City of Cambridge Inspectional Services, Roof - Building Permit (PDDL 1.0).
const url = 'https://data.cambridgema.gov/resource/79ih-g44d.json'
function day(value) {
  if (
    typeof value !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw invalidSourceRecord;
  return value
}
function dateOf(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT00:00:00(?:\.000)?$/.test(value)
  )
    throw Error('Invalid Cambridge date')
  return day(value.slice(0, 10))
}
function number(id) {
  if (typeof id !== 'string' || !/^[1-9]\d{0,14}$/.test(id))
    throw invalidSourceRecord;
  return id
}
function query(id) {
  return { id: [number(id)], $limit: ['2'] }
}
function permit(data, id) {
  if (
    !Array.isArray(data) ||
    data.length !== 1 ||
    data[0].id !== id ||
    data[0].permit_type !== 'Roof'
  )
    throw invalidSourceRecord;
  const row = data[0]
  dateOf(row.issue_date)
  return row
}
const clean = (s) =>
  s == null ? '' : String(s).trim().toUpperCase().replace(/\s+/g, ' ')
const bad =
  /\b(?:UNKNOWN|UNNAMED|NO NAME|UNKN|NA|NOT APPLICABLE|UNDEVELOPED|NOT PROVIDED|TBA|PENDING|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNDEFINED|VARIOUS|MULTIPLE|NONE|NULL|NO ADDRESS|NO STREET|NOT AVAILABLE|NOT ASSIGNED|VACANT|TBD|UNK|PO BOX|N\/A)\b/
function streetParts(raw) {
  const tokens = raw.replace(/\./g, '').split(' ')
  const dir = /^(?:[NS][EW]?|[EW])$/
  const post =
    tokens.length > 2 && dir.test(tokens.at(-1)) ? tokens.pop() : null
  const suffixes = {
    STREET: 'St',
    ST: 'St',
    AVE: 'Ave',
    AV: 'Ave',
    AVENUE: 'Ave',
    ROAD: 'Rd',
    RD: 'Rd',
    DRIVE: 'Dr',
    DR: 'Dr',
    COURT: 'Ct',
    CT: 'Ct',
    CIRCLE: 'Cir',
    CIR: 'Cir',
    LANE: 'Ln',
    LN: 'Ln',
    PLACE: 'Pl',
    PL: 'Pl',
    WAY: 'Way',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    TERRACE: 'Ter',
    TER: 'Ter',
    PARKWAY: 'Pkwy',
    PKWY: 'Pkwy',
    HIGHWAY: 'Hwy',
    HWY: 'Hwy',
    TRAIL: 'Trl',
    TRL: 'Trl',
    SQUARE: 'Sq',
    SQ: 'Sq',
    PATH: 'Path',
    PARK: 'Park',
    PK: 'Park',
    LOOP: 'Loop',
    PIKE: 'Pike',
    TURNPIKE: 'Tpke',
    TPKE: 'Tpke',
    EXT: 'Ext',
  }
  const suffix = tokens.length > 1 ? suffixes[tokens.at(-1)] : null
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    tokens.some((t) => dir.test(t)) ||
    /\b(?:APT|UNIT|SUITE|STE|REAR|LOT|BLDG|FLOOR|UNITS|UNKN|NA)\b| \d+$/.test(
      name,
    ) ||
    (!suffix && tokens.length > 1)
  )
    throw invalidSourceRecord;
  return {
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
  }
}
function address(r) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9 .'-]+?)(?:,? (?:UNIT |APT |SUITE |STE |#)#?([A-Z0-9]+(?:-[A-Z0-9]+)?))?, (CAMBRIDGE), (MA) (021(?:38|39|40|41|42)|02238)(?:-(\d{4}))?$/.exec(
      clean(r.full_address),
    )
  if (
    !m ||
    bad.test(m[2]) ||
    (m[3] &&
      (bad.test(m[3]) || /^(0+|REAR|UNIT|APT|SIDE|TBA|STE|SUITE)$/.test(m[3])))
  )
    throw invalidSourceRecord;
  const unit = m[3] || null
  for (const match of clean(r.roof_work_description).matchAll(
    /\b(?:UNIT|APT|SUITE)\s+#?([A-Z]?\d+[A-Z]?)\b/g,
  ))
    if (match[1] !== unit) throw invalidSourceRecord;
  return {
    street_number: m[1],
    ...streetParts(m[2]),
    unit_identifier: unit,
    city_name: m[4],
    state_code: m[5],
    postal_code: m[6],
    plus_four_postal_code: m[7] || null,
    country_code: 'US',
    county_name: 'Middlesex',
    route_number: null,
  }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const id = number(input.captures.request_identifier)
  const caps = input.captures.captures,
    req = caps[0]?.request
  const q = req?.multiValueQueryString,
    expected = query(id)
  if (
    caps.length !== 1 ||
    caps[0].name !== 'permit' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    !q ||
    Object.keys(q).length !== 2 ||
    Object.keys(expected).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]),
    )
  )
    throw invalidSourceRecord;
  const r = permit(JSON.parse(await readCapture('permit')), id)
  const site = address(r)
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  const status = {
    Active: 'Permitted',
    Complete: 'Completed',
    Cancelled: 'Cancelled',
    'On Hold': 'OnHold',
  }
  if (!Object.hasOwn(status, r.status)) throw Error('Unknown permit status')
  const improvement = {
    permit_number: id,
    permit_issue_date: dateOf(r.issue_date),
    improvement_type: 'Roofing',
    improvement_status: status[r.status],
    completion_date: null,
    contractor_type: null,
  }
  if (r.applicant_submit_date) {
    improvement.application_received_date = dateOf(r.applicant_submit_date)
    if (improvement.application_received_date > improvement.permit_issue_date)
      throw Error('Application after issuance')
  }
  if (/^ROOF REPLACEMENT\b/.test(clean(r.proposed_work_description)))
    improvement.improvement_action = 'Replacement'
  if (/^ROOF RECOVER\b/.test(clean(r.proposed_work_description)))
    improvement.improvement_action = 'Alteration'
  await emit('property_improvement', improvement)
  await emit('normalized_address', site)
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await emit('file', {
    name: 'Cambridge roof permit ' + id + '.json',
    original_url: url + '?id=' + id + '&%24limit=2',
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  const parcel = clean(r.mbl)
  if (parcel) {
    if (
      !/^\d+[A-Z]?-[0-9]+[A-Z]?(?:-[A-Z0-9]+)?$/.test(parcel) ||
      !/[1-9]/.test(parcel)
    )
      throw invalidSourceRecord;
    await emit('parcel', { parcel_identifier: parcel })
    await link(
      'parcel_has_property_improvement',
      'parcel',
      'property_improvement',
    )
    const property = {
      parcel_identifier: parcel,
      property_type: 'Building',
      property_legal_description_text: null,
    }
    if (
      ['One or Two Family Dwelling', 'Multi-Family Dwelling'].includes(
        r.building_use,
      )
    )
      property.property_usage_type = 'Residential'
    if (/^[1-9]\d{0,3}$/.test(r.dwelling_units))
      property.number_of_units = Number(r.dwelling_units)
    const zone = /(?:^|, )Zone Type: ([A-Z0-9.-]+)(?:,|$)/.exec(
      r.location_flags || '',
    )
    if (zone && !bad.test(zone[1])) property.zoning = zone[1]
    await emit('property', property)
    await link(
      'property_has_property_improvement',
      'property',
      'property_improvement',
    )
  }
  if (/^Wood \(Type \(IV\/V\)$/.test(r.construction_type)) {
    const structure = Object.fromEntries(
      'architectural_style_type attachment_type exterior_wall_material_primary exterior_wall_material_secondary exterior_wall_condition exterior_wall_insulation_type flooring_material_primary flooring_material_secondary subfloor_material flooring_condition interior_wall_structure_material interior_wall_surface_material_primary interior_wall_surface_material_secondary interior_wall_finish_primary interior_wall_finish_secondary interior_wall_condition roof_covering_material roof_underlayment_type roof_structure_material roof_design_type roof_condition roof_age_years gutters_material gutters_condition roof_material_type foundation_type foundation_material foundation_waterproofing foundation_condition ceiling_structure_material ceiling_surface_material ceiling_insulation_type ceiling_height_average ceiling_condition exterior_door_material interior_door_material window_frame_material window_glazing_type window_operation_type window_screen_material primary_framing_material secondary_framing_material structural_damage_indicators'
        .split(' ')
        .map((k) => [k, null]),
    )
    structure.primary_framing_material = 'Wood Frame'
    await emit('structure', structure)
    await link(
      'property_improvement_has_structure',
      'property_improvement',
      'structure',
    )
  }
  const firm = clean(r.firm_name)
  if (
    !bad.test(firm) &&
    /\b(?:INC|CO|LLC|LLP|CORP|LTD|ROOFING|CONSTRUCTION|BUILDERS|CONTRACTING|COMPANY)\b/.test(
      firm,
    )
  ) {
    await emit('company', {
      name: r.firm_name.trim(),
      sunbiz_document_number: null,
    })
    await link(
      'property_improvement_has_contractor',
      'property_improvement',
      'company',
    )
  }
  // The permit lists a license without identifying its holder. Keep only its source link.
  if (/^[A-Z]+-\d+$/.test(r.license_number)) {
    const license = { license_identifier: r.license_number }
    if (r.license_expiration_date)
      license.license_expiration_date = dateOf(r.license_expiration_date)
    await emit('license', license)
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
