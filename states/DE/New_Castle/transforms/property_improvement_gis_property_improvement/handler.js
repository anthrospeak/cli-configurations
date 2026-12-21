const url = 'https://gis.nccde.org/agsserver/rest/services/CustomMaps/Permits/MapServer/3/query'
const dateOf = (ms) => {
  if (!Number.isSafeInteger(ms) || ms <= 0) throw Error('Invalid permit timestamp')
  return new Date(ms).toISOString().slice(0, 10)
}
function item(a) {
  if (
    !Number.isSafeInteger(a.APKEY) ||
    a.APKEY < 1 ||
    typeof a.APNO !== 'string' ||
    !/^ *[A-Z0-9][A-Z0-9.-]* *$/.test(a.APNO)
  )
    throw Error('Invalid permit key or number')
  dateOf(a.ISSDTTM)
  return { request_identifier: String(a.APKEY), APNO: a.APNO, ISSDTTM: a.ISSDTTM }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes)
}
const query = (where, fields = '*') => ({
  where: [where],
  outFields: [fields],
  returnGeometry: ['false'],
  f: ['json'],
})
function selector(a) {
  const timestamp = new Date(a.ISSDTTM).toISOString().slice(0, 19).replace('T', ' ')
  return (
    'APKEY=' + a.request_identifier + " AND APNO='" + a.APNO + "' AND ISSDTTM=TIMESTAMP '" + timestamp + "'"
  )
}
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const unknown =
  /\b(?:UNK|UNKNOWN|INVALID|UNSPECIFIED|UNLISTED|NOT PROVIDED|TO BE DETERMINED|NOT KNOWN|UNAVAILABLE|UNASSIGNED|UNNAMED|UNDETERMINED|UNADDRESSED|UNDEFINED|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|NO (?:STREET|ADDRESS|NAME)|WITHHELD|REDACTED|VARIOUS|MULTIPLE|PENDING|TBD|TBA|NONE|NULL|VACANT|TEST|N\/?A|P\.?\s*O\.? BOX)\b/
const suffixes =
  'Rd St Cir Dr Ln Ct Ave Pike Way Blvd Pl Pkwy Ter Sq Aly Hwy Trl Path Run Xing Walk Loop Mews Rdg Bnd Plz Pt Row Grn Vw Cv Ctr Gln Park Ext Tpke Hts Lndg'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function address(line) {
  // Hansen may print the unit between house number and street.
  const text = clean(line).replace(/^(\d+[A-Z]?) (APT|UNIT|STE|SUITE) ([A-Z0-9-]+) (.+)$/, '$1 $4 $2 $3')
  const m = /^(.+?)(?:,? (?:APT |UNIT |SUITE |STE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(text)
  if (!m || unknown.test(text) || /^0+$/.test(m[2])) throw Error('Missing or placeholder street or unit')
  const words = m[1].split(' '),
    number = words.shift()
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null
  const raw = words.pop()
  const suffix =
    suffixes.find((s) => s.toUpperCase() === raw) ??
    {
      DRIVE: 'Dr',
      ROAD: 'Rd',
      STREET: 'St',
      AVENUE: 'Ave',
      COURT: 'Ct',
      LANE: 'Ln',
      HIGHWAY: 'Hwy',
      BOULEVARD: 'Blvd',
    }[raw]
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    !suffix ||
    !words.length ||
    words.some(
      (w) => direction.test(w) || !/^[-A-Z0-9']+$/.test(w) || /^(?:APT|STE|SUITE|BLDG|UNIT|LOT)$/.test(w),
    ) ||
    !/[A-Z]/.test(words.join('')) ||
    words.some((w) => /^0+$/.test(w))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'DE',
    county_name: 'New Castle',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: m[2] ?? null,
    route_number: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  if (
    captures.length !== 1 ||
    captures[0].name !== 'record' ||
    req?.url !== url ||
    req.method !== 'GET' ||
    !q ||
    req.body != null
  )
    throw invalidSourceRecord;
  function verify(expected) {
    if (
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
    )
      throw Error('Conflicting record selector')
  }
  const data = JSON.parse(await readCapture('record'))
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + type + '_' + from + '_' + to })
  const source = 'source_http_request_record'
  await writeJson(source, req)
  if (input.capture_documents?.record)
    await link('source_http_request_has_source_document', source, input.capture_documents.record)
  async function entity(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source)
  }
  const records = rows(data)
  if (records.length !== 1) throw Error('Missing or non-unique permit')
  const a = records[0],
    key = item(a)
  verify(query(selector(key)))
  if (
    input.captures.request_identifier !== key.request_identifier ||
    a.TMPLTYPE !== 'BLDG' ||
    !clean(a.APDESC) ||
    !clean(a.STAT)
  )
    throw invalidSourceRecord;
  const site = address(a.ADDRESS)
  if (site.street_number !== clean(a.STNO) || site.street_name !== clean(a.STNAME))
    throw invalidSourceRecord;
  const id = a.PRCLID
  if (typeof id !== 'string' || !/^\d{10}$/.test(id) || a.PARCELID !== id || clean(a.PARCEL_SUFFIX))
    throw invalidSourceRecord;
  const issue = dateOf(a.ISSDTTM)
  const applied = a.APDTTM == null ? null : dateOf(a.APDTTM)
  const final = a.FINDTTM == null ? null : dateOf(a.FINDTTM)
  const occupancy = a.COODTTM == null ? null : dateOf(a.COODTTM)
  if ((applied && applied > issue) || (final && final < issue) || (occupancy && occupancy < issue))
    throw Error('Inconsistent permit dates')
  const kind = clean(a.APDESC),
    work = clean(a.WORKTYPE),
    comments = clean(a.COMMENTS)
  const types = {
    'HVAC PERMIT': 'MechanicalHVAC',
    'PLUMBING PERMIT': 'Plumbing',
    'RESIDENTIAL ADDITION': 'BuildingAddition',
    'DEMOLITION PERMIT': 'Demolition',
    'COMMERCIAL BUILDING PERMIT': 'CommercialConstruction',
    'COMMERCIAL TENANT FITOUT': 'CommercialConstruction',
    'SINGLE FAMILY DWELLING': 'ResidentialConstruction',
    'MULTI-FAMILY RESIDENTIAL': 'ResidentialConstruction',
    'PRIVATE RESIDENT POOL/HOT TUB': 'PoolSpaInstallation',
    'MANUFACTURED HOME': 'MobileHomeRV',
    'RES PLUMB & HEAT REPLACEMENT': /\b(?:BOILER|FURNACE|HVAC)\b/.test(comments) ? 'MechanicalHVAC' : null,
  }
  const status = clean(a.STAT)
  const contractor = clean(a.CONTNAME),
    owner = contractor === 'HOMEOWNER PERMIT'
  const permit = {
    permit_number: clean(a.APNO),
    permit_issue_date: issue,
    application_received_date: applied,
    improvement_type: types[kind] ?? null,
    improvement_status:
      status === 'CLOSED' && final && occupancy
        ? 'Completed'
        : ({ OPEN: 'Permitted', CANCELLED: 'Cancelled', 'ON HOLD': 'OnHold' }[status] ?? null),
    completion_date: null,
    contractor_type: owner
      ? 'DIY'
      : ({ GENCON: 'GeneralContractor', UTIL: 'Specialist' }[clean(a.CONTTYPE)] ?? null),
  }
  // A declared valuation is not a fee. Finalization and occupancy do not
  // identify a final inspection, and may occur on different days.
  if (status === 'CLOSED' && final && final === occupancy) permit.permit_close_date = final
  if (owner) permit.is_owner_builder = true
  const action = {
    'BUILDING ADDITION': 'Addition',
    'NEW BUILDING': 'New',
    REPAIR: 'Repair',
    ALTERATION: 'Alteration',
    REPLACEMENT: 'Replacement',
    DEMOLITION: 'Remove',
  }[work]
  if (action && !(action === 'Replacement' && /^NEW SYSTEM\b/.test(comments)))
    permit.improvement_action = action
  if (!work && kind === 'DEMOLITION PERMIT') permit.improvement_action = 'Remove'
  const target = 'property_improvement'
  await entity(target, permit)
  await entity('normalized_address', site)
  await link('property_improvement_has_address', target, 'normalized_address')
  await entity('parcel', { parcel_identifier: id })
  await link('parcel_has_property_improvement', 'parcel', target)
  await entity('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await link('property_has_property_improvement', 'property', target)
  if (
    !owner &&
    !unknown.test(contractor) &&
    /\b(?:LLC|INC|LTD|CORP|COMPANY|CORPORATION|HEATING & AIR|PLUMBING|CONSTRUCTION)\.?$/.test(contractor)
  ) {
    await entity('company', { name: contractor, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', target, 'company')
  }
  // Only explicitly described permit scope, never inferred room characteristics.
  const basement = /^(\d+) SF FINISHED BASEMENT WITH EGRESS WINDOW\.?$/.exec(comments)
  if (basement && Number(basement[1]) > 0) {
    const size = Number(basement[1])
    await entity('layout', {
      space_type: 'Basement',
      space_type_index: '1',
      size_square_feet: size,
      has_windows: true,
      is_finished: true,
      is_exterior: false,
      flooring_material_type: null,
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
    })
    await link('property_improvement_has_layout', target, 'layout')
    await entity('structure', {
      finished_basement_area: size,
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
