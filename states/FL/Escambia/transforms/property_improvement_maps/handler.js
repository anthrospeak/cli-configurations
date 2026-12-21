const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(line, extra, city, postal, state = 'FL') {
  const road = upper(line).match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) (\d+[A-Z]?)$/,
  )
  const m =
    road ||
    upper(line)
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|PARK|RDG|HTS|CRES|VW|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN|BLDG|APT|UNIT|SUITE|STE)$/.test(m[6] || unit || '') ||
    /\b(?:BLK|BLOCK|OFF|OR|AND|UNDEFINED|NO ADDRESS|PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal)) ||
    (clean(extra) && !unit)
  )
    throw invalidSourceRecord;
  if (m[6] && unit && m[6] !== unit) throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: road ? road[5] : null,
    city_name: upper(city),
    postal_code: clean(postal),
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}

const url =
  'https://maps.cityofpensacola.com/arcgis/rest/services/MGO_Permits/MGO_Permits/MapServer/0/query'
function filter(id) {
  if (typeof id !== 'string' || !/^[1-9]\d{0,9}$/.test(id))
    throw invalidSourceRecord;
  return 'PermitID=' + id
}
function rows(j) {
  if (j.error || j.exceededTransferLimit || !Array.isArray(j.features))
    throw invalidSourceRecord;
  return j.features.map((f) => f.attributes)
}
function day(ms) {
  if (
    !Number.isSafeInteger(ms) ||
    ms < Date.UTC(2019, 10, 1) ||
    ms >= Date.UTC(2100, 0, 1) ||
    ms % 86400000
  )
    throw invalidSourceRecord;
  return new Date(ms).toISOString().slice(0, 10)
}
function selection(r) {
  if (!Number.isSafeInteger(r.PermitID) || !/^\d{2}-\d{2}-\d+$/.test(r.ProjectNumber))
    throw Error('Missing permit identifiers')
  const id = String(r.PermitID)
  filter(id)
  return { request_identifier: id, number: r.ProjectNumber, issued: day(r.DateIssued) }
}
function issued(r) {
  return r.Status === 'Issued' || r.Status === 'Closed'
}
function permit(data, id) {
  const records = rows(data)
  if (
    records.length !== 1 ||
    !issued(records[0]) ||
    selection(records[0]).request_identifier !== id
  )
    throw invalidSourceRecord;
  const r = records[0],
    unit = upper(r.UnitApt)
  if (
    r.Verified !== 1 ||
    upper(r.State) !== 'FL' ||
    !/^325\d{2}$/.test(clean(r.Zip)) ||
    !clean(r.WorkType) ||
    /^(TEST|VOID|DUPLICATE)\b/.test(upper(r.Description))
  )
    throw Error('Unverified Pensacola permit')
  const extra = unit && !/^(?:APT |UNIT |STE |SUITE |#)/.test(unit) ? 'UNIT ' + unit : unit
  const site = { ...address(r.Address, extra, r.City, r.Zip), county_name: 'Escambia' }
  const described = upper(r.Description).match(
    /^(?:UNIT|SUITE|STE|APT) #?([A-Z0-9-]+)\s*[:,-]/,
  )?.[1]
  if (described && described !== site.unit_identifier) throw invalidSourceRecord;
  const close = r.DateClosed == null ? undefined : day(r.DateClosed)
  if (close && (r.DateClosed < r.DateIssued || r.Status !== 'Closed'))
    throw Error('Conflicting close date')
  return { r, site, close }
}

function scope(r) {
  const work = upper(r.WorkType).replace(/ \([RC]\)$/, ''),
    description = upper(r.Description)
  const categories = [
    [/^MECHANICAL|^HVAC/, 'MechanicalHVAC'],
    [/^PLUMBING/, 'Plumbing'],
    [/^GAS\b/, 'GasInstallation'],
    [/^ELECTRIC/, 'Electrical'],
    [/^ROOF/, 'Roofing'],
    [/^FENCE/, 'Fencing'],
    [/^DOORS, WINDOWS|^WINDOW/, 'ExteriorOpeningsAndFinishes'],
    [/^ADDITION/, 'BuildingAddition'],
    [/^POOL|^SWIMMING POOL/, 'PoolSpaInstallation'],
    [/^DEMOLITION/, 'Demolition'],
    [/^FIRE (?:ALARM|SPRINKLER|SUPPRESSION)/, 'FireProtectionSystem'],
    [/^SOLAR/, 'Solar'],
    [/^DRIVEWAY/, 'DrivewayPermit'],
    [/^ACCESSORY|^ALTERATION|^REPAIR|^REMODEL/, 'GeneralBuilding'],
  ]
  const type =
    categories.find(([re]) => re.test(work))?.[1] ||
    (work === 'CURB CURT' && /\bDRIVEWAY\b/.test(description)
      ? 'DrivewayPermit'
      : /^NEW\b/.test(work) && r.Designation === 'Residential'
        ? 'ResidentialConstruction'
        : /^NEW\b/.test(work) && r.Designation === 'Commercial'
          ? 'CommercialConstruction'
          : null)
  const action = /CHANGE OUT|REPLACEMENT/.test(work)
    ? 'Replacement'
    : /^NEW\b/.test(work)
      ? 'New'
      : /^ADDITION/.test(work)
        ? 'Addition'
        : /^REPAIR/.test(work)
          ? 'Repair'
          : /^ALTERATION|^REMODEL/.test(work)
            ? 'Alteration'
            : /^DEMOLITION/.test(work)
              ? 'Remove'
              : /^(?:RE-?ROOF|REPLACE|REPLACEMENT)\b/.test(description)
                ? 'Replacement'
                : /^NEW\b/.test(description)
                  ? 'New'
                  : /^REPAIR\b/.test(description)
                    ? 'Repair'
                    : undefined
  return { improvement_type: type, improvement_action: action }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    request = captures[0]?.request,
    q = request?.multiValueQueryString
  const id = input.captures.request_identifier
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    request?.method !== 'GET' ||
    request.url !== url ||
    Object.keys(q || {}).length !== 4 ||
    Object.entries({ where: filter(id), outFields: '*', returnGeometry: 'false', f: 'json' }).some(
      ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v,
    ) ||
    input.captures.sourceUrl !==
      url + '?where=PermitID%3D' + id + '&outFields=*&returnGeometry=false&f=json'
  )
    throw invalidSourceRecord;
  const { r, site, close } = permit(JSON.parse(await readCapture('permit')), id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value) => {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('normalized_address', site)
  // Closure alone does not establish a completion date or a final inspection.
  const role = upper(r.ContactType),
    business = clean(r.BusinessName)
  await emit('property_improvement', {
    permit_number: r.ProjectNumber,
    permit_issue_date: day(r.DateIssued),
    permit_close_date: close,
    improvement_status: r.Status === 'Issued' ? 'Permitted' : null,
    completion_date: null,
    contractor_type: role === 'GENERAL CONTRACTOR' ? 'GeneralContractor' : null,
    ...scope(r),
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('file', {
    name: 'Pensacola permit ' + r.ProjectNumber + ' ' + clean(r.WorkType) + ' (' + r.Status + ')',
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  // Materials in a permit describe the permitted work, not a completed installation.
  if (
    /^ROOF\b/.test(upper(r.WorkType)) &&
    /^RE-?ROOF (?:\d+ SQS? )?CONCRETE TILE\b/.test(upper(r.Description))
  ) {
    await emit('structure', {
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
      roof_covering_material: 'Concrete Tile',
      roof_underlayment_type: null,
      roof_structure_material: null,
      roof_design_type: null,
      roof_condition: null,
      roof_age_years: null,
      gutters_material: null,
      gutters_condition: null,
      roof_material_type: 'Tile',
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
  // A contact with no role is not enough to establish a contractor.
  if (
    ['CONTRACTOR', 'GENERAL CONTRACTOR'].includes(role) &&
    /\b(?:LLC|INC|CORP|LTD|LP|CORPORATION)\.?$/i.test(business) &&
    !/[\/]|\b(?:REDACTED|UNKNOWN|EXEMPT|WITHHELD)\b/i.test(business)
  ) {
    await emit('company', { name: business, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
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
