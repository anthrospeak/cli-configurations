const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:0+ ADDRESS|UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO NAME|N\/?A|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
function address(line, city = null, zip = null, unit = null, county = true, allowBare = false) {
  const text = clean(line).replaceAll('.', '')
  const marker = /(?: (?:APT |UNIT |STE |SUITE |# ?)|#)([0-9A-Z-]+)$/
  const inline = marker.exec(text)?.[1]
  unit = clean(unit).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '') || null
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  const parts = text.replace(marker, '').split(' '),
    number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const pre = parts.length > 2 ? dir(parts[0]) : null
  if (pre) parts.shift()
  const post = parts.length > 2 ? dir(parts.at(-1)) : null
  if (post) parts.pop()
  const aliases = {
    ROAD: 'Rd',
    STREET: 'St',
    AVENUE: 'Ave',
    DRIVE: 'Dr',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    HIGHWAY: 'Hwy',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    AV: 'Ave',
  }
  const suffix =
    aliases[parts.at(-1)] ||
    'Rd St Ave Dr Ln Blvd Hwy Ct Cir Pl Ter Pkwy Trl Trce Way Loop Cv Sq Park Pt Run Xing Pass Walk Path Bnd Plz Aly Row Rdg Gln Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (!suffix &&
      !(allowBare && parts.length === 1 && /^[A-Z]{3,}$/.test(name)) &&
      !/^RUE [A-Z]+$/.test(name)) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(text) ||
    parts.some((s) => /^(N|S|E|W|NE|NW|SE|SW|BLDG|APT|UNIT|STE|SUITE|FLOOR)$/.test(s)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit))) ||
    (city !== null && (bad.test(city) || !/^[A-Z][A-Z '-]+$/.test(city))) ||
    (zip !== null && !/^\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: 'LA',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    ...(county ? { county_name: 'Orleans' } : {}),
    country_code: 'US',
  }
}

// City of New Orleans Safety & Permits BLDS export, CC0.
const url = 'https://data.nola.gov/resource/72f9-bi28.json'
const types = {
  ACCS: 'GeneralBuilding',
  BRAC: 'GeneralBuilding',
  DEMO: 'Demolition',
  DEMI: 'Demolition',
  ERPR: 'Electrical',
  SERV: 'Electrical',
  ESGN: 'Electrical',
  EVCH: 'Electrical',
  EVIN: 'Electrical',
  EVAC: 'Electrical',
  EGEN: 'Electrical',
  ETMP: 'Electrical',
  LOOP: 'Electrical',
  FGAS: 'GasInstallation',
  HVAC: 'MechanicalHVAC',
  MECH: null,
  NEWC: 'GeneralBuilding',
  PLMB: 'Plumbing',
  RNVN: 'GeneralBuilding',
  RNVS: 'GeneralBuilding',
  RENO: 'GeneralBuilding',
  REPR: 'GeneralBuilding',
  ROOF: 'Roofing',
  SOLR: 'Solar',
  SAPP: 'Solar',
  POOL: 'PoolSpaInstallation',
  RDRV: 'DrivewayPermit',
  RSTC: 'RightOfWayPermit',
  SATT: null,
  SBIL: null,
  HOOD: null,
  SMCL: null,
}
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3})?$/.test(s) ||
    new Date(s.slice(0, 10)).toISOString().slice(0, 10) !== s.slice(0, 10)
  )
    throw invalidSourceRecord;
  return s.slice(0, 10)
}
function query(id) {
  if (
    typeof id !== 'string' ||
    !/^\d\d-\d{5}-[A-Z0-9]+$/.test(id) ||
    !Object.hasOwn(types, id.split('-')[2])
  )
    throw invalidSourceRecord;
  return { permitnum: [id], $limit: ['2'] }
}
function check(a, id) {
  query(id)
  if (
    a.permitnum !== id ||
    a.publisher !== 'City of New Orleans' ||
    a.permittype !== id.split('-')[2] ||
    !a.permittypedesc ||
    a.permittypedesc !== a.workclass
  )
    throw invalidSourceRecord;
  return date(a.issuedate)
}
function select(rows, id) {
  if (!Array.isArray(rows) || rows.length !== 1) throw invalidSourceRecord;
  const a = rows[0],
    issue = check(a, id),
    applied = a.applieddate ? date(a.applieddate) : null,
    closed = a.completedate ? date(a.completedate) : null
  if (
    /^(?:\*+\s*)?TEST\b/i.test(a.description?.trim()) ||
    (applied && applied > issue) ||
    (closed && issue > closed) ||
    !a.statuscurrent ||
    /void|duplicate|withdrawn|denied/i.test(a.statuscurrent)
  )
    throw Error('Invalid issuance or status')
  if (
    clean(a.originalcity) !== 'NEW ORLEANS' ||
    a.originalstate !== 'LA' ||
    !/^701\d\d$/.test(a.originalzip) ||
    !a.originaladdress1 ||
    (a.pin != null &&
      (typeof a.pin !== 'string' || !/^(?:[1-9]\d{7}|[1-9]\d[\dW]\d{6})$/.test(a.pin)))
  )
    throw invalidSourceRecord;
  const site = address(a.originaladdress1, clean(a.originalcity), a.originalzip)
  const desc = clean(a.description)
  if (/\b(?:APTS|SUITES|UNITS|BLDG)\b/.test(desc)) throw Error('Ambiguous scope')
  for (const m of desc.matchAll(
    /\b(?:APT|SUITE|STE|UNIT|APARTMENT|CONDO)\b\.?\s*#?\s*([A-Z]*\d+[A-Z0-9-]*|[A-Z])\b/g,
  )) {
    if (
      site.unit_identifier !== m[1] ||
      /^\s*(?:[&,/]|AND\b|THRU\b|TO \d)/.test(desc.slice(m.index + m[0].length))
    )
      throw invalidSourceRecord;
  }
  if (a.fee != null && !/^\d+(?:\.\d\d?)?$/.test(a.fee)) throw Error('Invalid fee')
  return { site, a, issue, applied, closed, desc }
}
async function evidence({ input, readCapture, writeJson, writeRelationship }, field, title) {
  const captures = input.captures.captures,
    request = captures[0]?.request,
    q = request?.multiValueQueryString,
    id = q?.[field]?.[0],
    expected = query(id)
  if (
    captures.length !== 1 ||
    captures[0].name !== 'source' ||
    request?.url !== url ||
    request.method !== 'GET' ||
    request.body != null ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw invalidSourceRecord;
  const record = select(JSON.parse(await readCapture('source')), id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.source,
  )
  await emit('file', {
    name: 'Orleans Parish ' + title,
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A'),
  })
  await emit('normalized_address', record.site)
  return { ...record, link, emit }
}

async function mapPreparedRecord(ctx) {
  const { a, issue, applied, closed, desc, link, emit } = await evidence(
    ctx,
    'permitnum',
    'Safety and Permits BLDS',
  )
  if (a.permitnum !== ctx.input.captures.request_identifier)
    throw invalidSourceRecord;
  const code = a.permittype
  let type = types[code],
    action = null
  if (code === 'NEWC') {
    action = 'New'
    if (a.permitclassmapped === 'Residential') type = 'ResidentialConstruction'
    else if (/commercial|business use/i.test(a.permitclass)) type = 'CommercialConstruction'
  }
  if (['RNVN', 'RNVS', 'RENO'].includes(code)) {
    action = 'Alteration'
    if (
      /\b(?:REAR|BUILDING|ROOM|SECOND STORY) ADDITION\b/.test(desc) &&
      !/(?:NO|WITHOUT) .*ADDITION/.test(desc)
    ) {
      type = 'BuildingAddition'
      action = 'Addition'
    }
  }
  if (
    /\bADDITION OF A (?:SMALL |CRAFTING )?(?:MUDROOM|ROOM)\b/.test(desc) &&
    !/(?:NO|WITHOUT) .*ADDITION/.test(desc)
  ) {
    type = 'BuildingAddition'
    action = 'Addition'
  }
  if (/^INSTALL .*SOLAR PANEL SYSTEM/.test(desc)) {
    type = 'Solar'
    action = 'New'
  }
  if (code === 'ACCS' && /^BUILDING A SHED/.test(desc)) action = 'New'
  if (code === 'ACCS' && /\bGENERATOR\b/.test(desc)) type = 'Electrical'
  if (code === 'SERV' && /^RE-?WIRING ONLY/.test(desc)) action = 'Alteration'
  if (code === 'REPR') action = 'Repair'
  if (code === 'ROOF') action = 'Replacement'
  if (type === 'Demolition') action = 'Remove'
  const status =
    /^Finaled$/i.test(a.statuscurrent) || a.statuscurrentmapped === 'Permit Finaled'
      ? 'Completed'
      : /cancel/i.test(a.statuscurrent)
        ? 'Cancelled'
        : /expired|closed/i.test(a.statuscurrent)
          ? null
          : 'Permitted'
  const contractor = /^General(?:, General)*$/.test(a.contractortrademapped)
    ? 'GeneralContractor'
    : /^(Electrical|Mechanical|Plumbing)$/.test(a.contractortrademapped)
      ? 'Specialist'
      : null
  // BLDS completedate is administrative closure, not a construction or inspection date.
  await emit('property_improvement', {
    permit_number: a.permitnum,
    application_received_date: applied,
    permit_issue_date: issue,
    permit_close_date: closed,
    completion_date: null,
    improvement_status: status,
    improvement_type: type,
    improvement_action: action,
    contractor_type: contractor,
    ...(a.fee != null ? { fee: Number(a.fee) } : {}),
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
  if (a.pin) {
    await emit('parcel', { parcel_identifier: a.pin })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
  const raw = a.contractorcompanyname?.trim()
  const parts = raw?.split(/(?<=LLC|INC\.),\s+/i) || []
  const name =
    new Set(parts.map((p) => clean(p).replace(/[,. ]/g, ''))).size === 1 ? parts[0] : null
  const corporate =
    name &&
    /\b(?:LLC|L\.L\.C\.?|INC\.?|CORP\.?|LLP|LP)$/i.test(name) &&
    !/[;|\/]|\bDBA\b|\b(?:LLC|INC\.?|CORP\.?)\s*[, &]+\w/i.test(name)
  if (corporate) {
    await emit('company', { name, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
  }
  if (/^[A-Z0-9]+-[0-9]+$/.test(a.contractorlicnum)) {
    await emit('license', {
      license_identifier: a.contractorlicnum,
      license_issuing_authority_name: a.publisher,
      license_authority_level_type: 'PublicLocal',
      license_issuing_state_code: a.originalstate,
    })
    if (corporate) await link('contractor_has_license', 'company', 'license')
  }

  // Use equipment explicitly described in a finaled installation. SEER2
  // is a distinct metric from SEER. Gas alone does not establish fuel subtype.
  if (
    code === 'HVAC' &&
    status === 'Completed' &&
    /^INSTALL(?:ATION OF|ED)?\b/.test(desc) &&
    !/(?:REPAIR|REMOV|EXISTING|NO CHANGE)/.test(desc)
  ) {
    const equipment =
      /\b(GOODMAN|TRANE|LENNOX|CARRIER|RHEEM|YORK|DAIKIN|BRYANT|RUUD)\s+(?:[\d.]+\s*SEER2?\s+)?(?:SYSTEM|UNIT|HVAC|FURNACE|HEAT PUMP)S?\b/i.exec(
        a.description,
      )
    const heat = /\bWITH GAS HEAT\b/.test(desc) ? 'Gas' : null
    if (equipment || heat) {
      await emit('utility', {
        cooling_system_type: null,
        public_utility_type: null,
        sewer_type: null,
        water_source_type: null,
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
        heating_system_type: heat,
        hvac_equipment_manufacturer: equipment?.[1] || null,
      })
      await link('property_improvement_has_utility', 'property_improvement', 'utility')
    }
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
