const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO NAME|N\/?A|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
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
    ...(county ? { county_name: 'East Baton Rouge' } : {}),
    country_code: 'US',
  }
}

const url = 'https://data.brla.gov/resource/7fq7-8j7r.json'
const query = (id) => ({ permitid: [id], $limit: ['1000'] })
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^20\d\d-\d\d-\d\d(?:T00:00:00\.000)?$/.test(s) ||
    new Date(s.slice(0, 10)).toISOString().slice(0, 10) !== s.slice(0, 10)
  )
    throw invalidSourceRecord;
  return s.slice(0, 10)
}
const work = [
  [/^Re-Roof /, 'Roofing', 'Replacement'],
  [/^Generator Permit /, 'Electrical'],
  [/^Electrical Permit /, 'Electrical'],
  [/^Plumbing Permit /, 'Plumbing'],
  [/^Mechanical Permit /, 'MechanicalHVAC'],
  [/^Gas Test Permit /, 'GasInstallation'],
  [/^Fence Permit /, 'Fencing'],
  [/^Window Replacement /, 'ExteriorOpeningsAndFinishes', 'Replacement'],
  [/^Solar Permit /, 'Solar'],
  [/^Demolition Permit /, 'Demolition', 'Remove'],
  [/^Existing Bldg - (?:Addition|Remodel with Addition)/, 'BuildingAddition', 'Addition'],
  [/^Existing Bldg - Remodel Only /, 'GeneralBuilding', 'Alteration'],
  [/^New Building Permit \(R\)$/, 'ResidentialConstruction', 'New'],
  [/^New Building (?:Permit|\(Shell Only\)) \(C\)$/, 'CommercialConstruction', 'New'],
  [/^Swimming Pool /, 'PoolSpaInstallation'],
  [/^Driveway Permit /, 'DrivewayPermit'],
  [/^Structure Moving /, 'StructureMove'],
  [/^(?:Manufactured|Manuf )\(HUD\)/, 'MobileHomeRV'],
  [/^(?:Small Lot Grading|Land Clearing|Parking Lot) Permit/, 'SiteDevelopment'],
  [
    /^(?:Special Foundation Permit|Accessory Structure|Interior Shell Buildout) /,
    'GeneralBuilding',
  ],
  [
    /^(?:Occupancy Permit|Commercial Occupancy|Change in Occupancy\/Use Classification|Sign Permit|Cell Tower|Security Camera|Temporary Construction Trailer|Small Cell Unit)/,
    null,
  ],
]
function classification(a) {
  return work.find(([pattern]) => pattern.test(a.permittype))
}
function validId(id) {
  if (typeof id !== 'string' || !/^\d+$/.test(id) || /^0+$/.test(id))
    throw invalidSourceRecord;
}
function select(rows, id) {
  validId(id)
  if (!Array.isArray(rows) || !rows.length || rows.length >= 1000)
    throw invalidSourceRecord;
  // Each contractor can generate a row. Only combine rows for the same permit.
  const identity = (row) =>
    JSON.stringify(
      Object.keys(row)
        .filter((k) => !['contractorname', 'contractoraddress'].includes(k))
        .sort()
        .map((k) => [k, row[k]]),
    )
  if (rows.some((r) => identity(r) !== identity(rows[0]))) throw invalidSourceRecord;
  const a = rows[0],
    kind = classification(a)
  if (
    a.permitid !== id ||
    a.parishname !== 'East Baton Rouge' ||
    a.state1 !== 'LA' ||
    typeof a.permitnumber !== 'string' ||
    !/^\d[\dA-Z-]*$/.test(a.permitnumber) ||
    /^0+$/.test(a.permitnumber) ||
    !kind
  )
    throw invalidSourceRecord;
  const city = clean(a.city1),
    zip = clean(a.zip)
  if (
    !/^(?:707|708)\d{2}(?:-\d{4})?$/.test(zip) ||
    clean(a.address) !== [clean(a.streetaddress), city, 'LA', zip].join(' ')
  )
    throw invalidSourceRecord;
  // Older records may put the suite in the scope instead of streetaddress.
  const description = clean(a.projectdescription)
  const markers = [
    ...description.matchAll(/\b(?:SUITE|STE|UNIT|APT|APARTMENT|CONDO)\.?\s*#?\s*([A-Z0-9-]+)\b/g),
  ].filter((m) => /^(?:SUITE|STE|UNIT|APT|APARTMENT|CONDO)\b/.test(m[0]))
  const units = new Set()
  for (const m of markers) {
    const rest = description.slice(m.index + m[0].length)
    if (
      !/^(?:[A-Z]|[A-Z]*\d+[A-Z0-9]*)$/.test(m[1]) ||
      /^\s*(?:[&,/]|AND\b|THRU\b|TO \d)/.test(rest)
    )
      throw Error('Ambiguous project unit')
    units.add(m[1])
  }
  if (units.size > 1 || /\b(?:UNITS|SUITES|APTS|BLDG)\b/.test(description))
    throw Error('Unresolved project units')
  const site = address(a.streetaddress, city, zip, [...units][0])
  const issue = date(a.issueddate),
    applied = a.creationdate ? date(a.creationdate) : null
  if (applied && applied > issue) throw Error('Application after issue')
  if (a.permitfee != null && !/^\d+(?:\.\d{1,2})?$/.test(a.permitfee))
    throw Error('Invalid permit fee')
  return { a, site, kind, issue, applied, contractors: rows.map((r) => r.contractorname) }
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
    name: 'East Baton Rouge Parish ' + title,
    original_url: input.captures.sourceUrl,
  })
  await emit('normalized_address', record.site)
  return { ...record, link, emit }
}

async function mapPreparedRecord(ctx) {
  const { a, contractors, kind, issue, applied, link, emit } = await evidence(
    ctx,
    'permitid',
    'Building Permits',
  )
  if (a.permitid !== ctx.input.captures.request_identifier)
    throw invalidSourceRecord;
  const details = clean(a.projectdescription)
  const action =
    kind[2] ||
    (/^CHANGE OUT\b/.test(details) ? 'Replacement' : null) ||
    (/\bREPAIR\b/.test(details) && !/(REPLAC|NEW |INSTALL)/.test(details) ? 'Repair' : null)
  await emit('property_improvement', {
    permit_number: a.permitnumber,
    permit_issue_date: issue,
    application_received_date: applied,
    improvement_type: kind[1],
    improvement_action: action,
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
    ...(a.permitfee != null ? { fee: Number(a.permitfee) } : {}),
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('property_improvement_has_file', 'property_improvement', 'file')
  // The contact after a dash is not part of the contractor's corporate name.
  const names = new Set()
  for (const contractor of contractors) {
    const name =
      /^(.+?\b(?:LLC|L\.L\.C\.?|INC\.?|CORP\.?|LLP|LP))(?:\s+-\s+[a-zA-Z .'’-]+)?$/i.exec(
        contractor?.trim(),
      )?.[1]
    if (name && !/[;&]|\bDBA\b/i.test(name)) {
      if (names.has(clean(name))) continue
      names.add(clean(name))
      const key = await emit(
        'company',
        { name, sunbiz_document_number: null },
        'company_' + names.size,
      )
      await link('property_improvement_has_contractor', 'property_improvement', key)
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
