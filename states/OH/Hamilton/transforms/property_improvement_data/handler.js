const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const directions = /^(N|E|S|W|NE|SE|SW|NW)$/
const suffixes =
  'St Ave Blvd Rd Dr Ct Pl Pkwy Ln Ter Cir Way Aly Hwy Trl Sq Run Pike Pt Vw Path Walk Hl Rdg Row Park'.split(
    ' ',
  )
const unknown =
  /\b(?:UNKNOWN|UNK|UNDEFINED|NOT ASSIGNED|NOT APPLICABLE|NONAME|NO STREET|NOT KNOWN|NOT PROVIDED|UNDEVELOPED|NO NUMBER|SITUS|UNIDENTIFIED|NULL|NONE|TBD|TEST|PENDING|UNASSIGNED|UNNAMED|UNAVAILABLE|NO NAME|NO ADDRESS|NO SITUS|ADDRESS|UNDETERMINED|NOT AVAILABLE|VARIOUS|MULTIPLE|VACANT|NA|PO BOX|N A)\b/

function site(line, city = null, zip = null) {
  const value = clean(line).toUpperCase()
  const match =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9'. -]+?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+))?$/.exec(
      value,
    )
  if (!match || unknown.test(value) || (match[3] && !/[A-Z1-9]/.test(match[3])))
    throw Error('Invalid property address')
  const words = match[2].split(' ')
  const post = directions.test(words.at(-1)) ? words.pop() : null
  const end = words.pop()
  const suffix =
    { AV: 'Ave', WY: 'Way', LA: 'Ln', HILL: 'Hl', RIDGE: 'Rdg', VIEW: 'Vw' }[end] ||
    suffixes.find((s) => s.toUpperCase() === end)
  const pre = directions.test(words[0]) ? words.shift() : null
  if (
    !suffix ||
    !words.length ||
    words.some(
      (w) => !/[A-Z]/.test(w) || directions.test(w) || /^(?:APT|UNIT|STE|SUITE|LOT|BLDG)$/.test(w),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: match[1],
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: match[3] || null,
    route_number: null,
    city_name: city,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Hamilton',
    state_code: 'OH',
    country_code: 'US',
  }
}

const endpoint = 'https://data.cincinnati-oh.gov/resource/uhjb-xac9.json'
function calendar(day) {
  if (
    typeof day !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(day) ||
    !Number.isFinite(Date.parse(day)) ||
    new Date(day).toISOString().slice(0, 10) !== day
  )
    throw invalidSourceRecord;
  return day
}
function datePart(value) {
  if (typeof value !== 'string' || !/T00:00:00\.000$/.test(value))
    throw Error('Invalid permit timestamp')
  return calendar(value.slice(0, -13))
}
function key(row) {
  if (
    typeof row[':id'] !== 'string' ||
    !/^row-[A-Za-z0-9._~-]+$/.test(row[':id']) ||
    typeof row.permitnum !== 'string' ||
    !/^[A-Z0-9-]{5,25}$/.test(row.permitnum)
  )
    throw invalidSourceRecord;
  return {
    request_identifier: row[':id'],
    permit_number: row.permitnum,
    issued: datePart(row.issueddate),
  }
}
function where(k) {
  return (
    ":id = '" +
    k.request_identifier +
    "' AND permitnum = '" +
    k.permit_number +
    "' AND issueddate = '" +
    k.issued +
    "T00:00:00.000'"
  )
}
function permit(rows) {
  if (!Array.isArray(rows) || rows.length !== 1) throw invalidSourceRecord;
  const a = rows[0],
    k = key(a)
  if (
    typeof a.originaladdress1 !== 'string' ||
    a.originalcity !== 'CINCINNATI' ||
    a.originalstate !== 'OH' ||
    a.jurisdiction !== 'CINCINNATI' ||
    (a.originalzip && !/^45\d{3}(?:-\d{4})?$/.test(a.originalzip))
  )
    throw Error('Invalid Cincinnati site')
  if (a.link && !a.link.endsWith('?QSPerm=' + k.permit_number))
    throw Error('Conflicting permit number')
  const address = site(a.originaladdress1, a.originalcity, a.originalzip || null)
  if (a.pin != null && typeof a.pin !== 'string') throw invalidSourceRecord;
  const parcel = a.pin?.replace(/^"(\d+)"$/, '$1')
  if (a.pin && (!/^0\d{11}$/.test(parcel) || /^0+$/.test(parcel)))
    throw invalidSourceRecord;
  const applied = a.applieddate && datePart(a.applieddate)
  if (applied > k.issued) throw Error('Conflicting permit dates')
  if (a.fee != null && !/^\d+(?:\.\d+)?$/.test(a.fee)) throw Error('Invalid fee')
  return { a, k, address, parcel, applied }
}

function writer({ input, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function source(key) {
    const request = input.captures.captures.find((c) => c.name === key)?.request
    if (request?.method !== 'GET') throw Error('Missing source request')
    await writeJson('source_http_request_' + key, request)
    await link(
      'source_http_request_has_source_document',
      'source_http_request_' + key,
      input.capture_documents[key],
    )
    return request
  }
  async function emit(type, name, data, ...sources) {
    await writeJson(name, data)
    for (const key of sources)
      await link(type + '_has_source_http_request', name, 'source_http_request_' + key)
  }
  return { link, source, emit }
}

async function mapPreparedRecord(ctx) {
  const { source, emit, link } = writer(ctx)
  const request = await source('permit')
  const { a, k, address, parcel, applied } = permit(JSON.parse(await ctx.readCapture('permit')))
  const query = request.multiValueQueryString
  if (
    ctx.input.captures.captures.length !== 1 ||
    !ctx.input.captures.sourceUrl.startsWith(endpoint + '?') ||
    request.url !== endpoint ||
    query?.$select?.[0] !== '*,:id' ||
    query?.$where?.length !== 1 ||
    query.$where[0] !== where(k) ||
    ctx.input.captures.request_identifier !== k.request_identifier
  )
    throw invalidSourceRecord;
  const kind = {
    'Plumbing Permits': 'Plumbing',
    HVAC: 'MechanicalHVAC',
    'Fire Protection Systems': 'FireProtectionSystem',
    'Excavation/Fill': 'SiteDevelopment',
    Electrical: 'Electrical',
    Demolition: 'Demolition',
    Building:
      a.permitclass === 'RCO'
        ? 'ResidentialConstruction'
        : a.permitclass === 'OBC'
          ? 'CommercialConstruction'
          : 'GeneralBuilding',
  }[a.permittypemapped]
  const status = {
    'Permit Finaled': 'Completed',
    'Permit Issued': 'Permitted',
    'Permit Cancelled': 'Cancelled',
    'Permit On Hold': 'OnHold',
  }[a.statuscurrentmapped]
  const action = {
    ALT: 'Alteration',
    ADD: 'Addition',
    RPR: 'Repair',
    RPL: 'Replacement',
    NEW: 'New',
  }[/^[RC](ALT|ADD|RPR|RPL|NEW)$/.exec(a.workclass)?.[1]]
  if (
    (a.statuscurrent === 'CLOSED' && status === 'Permitted') ||
    (a.statuscurrent === 'ISSUED' && status === 'Completed')
  )
    throw Error('Inconsistent permit status')
  // COMPLETEDDATE is scheduled. COMPANYNAME identifies the applicant only.
  await emit(
    'property_improvement',
    'property_improvement',
    {
      permit_number: k.permit_number,
      permit_issue_date: k.issued,
      application_received_date: applied,
      improvement_status: status ?? null,
      improvement_type: kind ?? null,
      improvement_action: action,
      completion_date: null,
      contractor_type: null,
      fee: a.fee == null ? undefined : Number(a.fee),
    },
    'permit',
  )
  await emit('normalized_address', 'normalized_address', address, 'permit')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (parcel) {
    await emit('parcel', 'parcel', { parcel_identifier: parcel }, 'permit')
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    await emit(
      'property',
      'property',
      {
        parcel_identifier: parcel,
        property_type: 'LandParcel',
        property_legal_description_text: null,
      },
      'permit',
    )
    await link('property_has_property_improvement', 'property', 'property_improvement')
  }
  await emit(
    'file',
    'file',
    {
      name: 'Cincinnati permit ' + k.permit_number,
      original_url: ctx.input.captures.sourceUrl.replaceAll('*', '%2A'),
    },
    'permit',
  )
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
