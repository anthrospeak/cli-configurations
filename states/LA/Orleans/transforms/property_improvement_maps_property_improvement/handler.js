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

// Historical city Revenue map. Date fields are Central time with DST,
// while ArcGIS serializes each feature's timestamp in UTC milliseconds.
const url = 'https://maps.nola.gov/server/rest/services/Revenue/Revenue_Layers/MapServer/2/query'
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms < Date.UTC(2018, 0, 1)) throw invalidSourceRecord;
  const year = new Date(ms).getUTCFullYear()
  const sunday = (month, week, hour) =>
    Date.UTC(
      year,
      month,
      (week - 1) * 7 + ((7 - new Date(Date.UTC(year, month, 1)).getUTCDay()) % 7) + 1,
      hour,
    )
  const start = sunday(2, 2, 8),
    end = sunday(10, 1, 7)
  return new Date(ms - 3600000 * (ms >= start && ms < end ? 5 : 6)).toISOString().slice(0, 10)
}
const work = {
  ACCS: 'Accessory Structure',
  RNVN: 'Renovation (Non-Structural)',
  RNVS: 'Renovation (Structural)',
  NEWC: 'New Construction',
  DEMI: 'Interior Demolition',
  DEMO: 'Demolition',
  POOL: 'Swimming Pool',
  REPR: 'Repair',
  RENO: 'Renovation (Structural or Non-structural)',
  ROOF: 'Residential Re-Roofing',
}
function query(id) {
  if (
    typeof id !== 'string' ||
    !/^\d\d-\d{5}-[A-Z]+$/.test(id) ||
    !Object.hasOwn(work, id.split('-')[2])
  )
    throw invalidSourceRecord;
  return {
    where: ["NumString='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function checked(a, id) {
  query(id)
  if (
    a.NumString !== id ||
    work[id.split('-')[2]] !== a.PermitType ||
    !/^\d+$/.test(a.PrmtID) ||
    /^(?:\*+\s*)?TEST\b/i.test(a.Descr?.trim())
  )
    throw invalidSourceRecord;
  return day(a.IssueDate)
}
function select(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes,
    issue = checked(a, id),
    site = address(a.Address),
    desc = clean(a.Descr)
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
  return { a, site, issue, desc }
}
async function evidence({ input, readCapture, writeJson, writeRelationship }, field, title) {
  const captures = input.captures.captures,
    request = captures[0]?.request,
    q = request?.multiValueQueryString,
    id = q?.[field]?.[0],
    expected = query(id.slice(11, -1))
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
  const record = select(JSON.parse(await readCapture('source')), id.slice(11, -1))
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
  const { a, issue, desc, link, emit } = await evidence(ctx, 'where', 'Revenue Building Permits')
  if (a.NumString !== ctx.input.captures.request_identifier)
    throw invalidSourceRecord;
  const code = a.NumString.split('-')[2]
  let type = 'GeneralBuilding',
    action = null
  if (code === 'NEWC') {
    action = 'New'
    if (a.ProposedUseCategory === 'Residential') type = 'ResidentialConstruction'
    else if (/commercial|business use/i.test(a.LandUse)) type = 'CommercialConstruction'
  }
  if (['RNVN', 'RNVS', 'RENO'].includes(code)) {
    action = 'Alteration'
    if (
      /\b(?:(?:REAR|BUILDING|ROOM|SECOND STORY) ADDITION|ADDITION OF A (?:SMALL |CRAFTING )?(?:MUDROOM|ROOM))\b/.test(
        desc,
      ) &&
      !/(?:NO|WITHOUT) .*ADDITION/.test(desc)
    ) {
      type = 'BuildingAddition'
      action = 'Addition'
    }
    if (/^INSTALL .*SOLAR PANEL SYSTEM/.test(desc)) {
      type = 'Solar'
      action = 'New'
    }
  }
  if (code === 'ACCS' && /^BUILDING A SHED/.test(desc)) action = 'New'
  if (code === 'ACCS' && /\bGENERATOR\b/.test(desc)) type = 'Electrical'
  if (code === 'REPR') action = 'Repair'
  if (code === 'ROOF') {
    type = 'Roofing'
    action = 'Replacement'
  }
  if (code === 'DEMO' || code === 'DEMI') {
    type = 'Demolition'
    action = 'Remove'
  }
  if (code === 'POOL') type = 'PoolSpaInstallation'
  await emit('property_improvement', {
    permit_number: a.NumString,
    permit_issue_date: issue,
    completion_date: null,
    improvement_status: 'Permitted',
    improvement_type: type,
    improvement_action: action,
    contractor_type: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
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
