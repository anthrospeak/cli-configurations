// Kansas City spans multiple counties. Require the City's Clay district on every permit.
const url = 'https://data.kcmo.org/resource/w8jz-wjgn.json'
const trades = {
  Building: 'GeneralBuilding',
  Mechanical: 'MechanicalHVAC',
  'Fire Sprinkler': 'FireProtectionSystem',
  Electrical: 'Electrical',
  Plumbing: 'Plumbing',
  Demolition: 'Demolition',
}
const types = Object.keys(trades).flatMap((k) =>
  ['Residential', 'Commercial'].map((c) => 'CPPU - ' + k + ' (' + c + ')'),
)
function day(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d:\d\d(?:\.\d+)?)?$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    value < '1901-01-01' ||
    new Date(value.slice(0, 10)).toISOString().slice(0, 10) !==
      value.slice(0, 10)
  )
    throw invalidSourceRecord;
  if (value.slice(0, 10) > new Date().toISOString().slice(0, 10))
    throw invalidSourceRecord;
  return value.slice(0, 10)
}
function permit(rows, id) {
  if (!Array.isArray(rows) || rows.length !== 1)
    throw invalidSourceRecord;
  const a = rows[0]
  if (
    typeof id !== 'string' ||
    !/^[A-Z0-9][-A-Z0-9.]+$/.test(id) ||
    a.permit_number !== id ||
    a.district !== 'Clay' ||
    !types.includes(a.permit_type) ||
    !a.main_address_line1 ||
    typeof a.main_address_line1 !== 'string' ||
    typeof a.main_address_line2 !== 'string' ||
    !a.main_address_line2 ||
    (a.main_parcel_number != null &&
      !/^[1-9]\d*$/.test(a.main_parcel_number)) ||
    /^0+$/.test(id) ||
    /^(UNKNOWN|NONE|TBD|TEST|PENDING|N-A)$/.test(id)
  )
    throw invalidSourceRecord;
  day(a.issue_date)
  return a
}

const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const suffixes =
  'AVE BLVD ST RD TER PL LN DR CT CIR WAY TRL PKWY EXPY HWY SQ PT PASS LOOP TRFY FWY ROW WALK XING HLS VW CV PK PLZ PATH RUN HTS RDG'
    .split(' ')
    .filter((s) => s !== 'PK')
const direction = /^(N|NE|E|SE|S|SW|W|NW)$/
function address(line, city, state, zip, county = true) {
  const words = clean(line).replaceAll('.', '').split(' ')
  const number = words.shift(),
    pre = direction.test(words[0]) ? words.shift() : null
  let unit = null,
    post = null
  if (
    words.length > 2 &&
    !suffixes.includes(words.at(-1)) &&
    !direction.test(words.at(-1))
  ) {
    unit = words.pop().replace(/^#/, '')
    if (/^(UNIT|APT|STE|SUITE|#)$/.test(words.at(-1))) words.pop()
    if (!/^[A-Z0-9-]*\d[A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))
      throw invalidSourceRecord;
  }
  if (direction.test(words.at(-1))) post = words.pop()
  const suffix = words.pop(),
    street = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffixes.includes(suffix) ||
    /^0+$/.test(street) ||
    /\b(?:UNITS?|APT|STE|SUITE|NOT AVAILABLE|PLACEHOLDER|UNADDRESSED|TBA)\b/.test(
      street,
    ) ||
    !/^[A-Z0-9 '-]+$/.test(street) ||
    words.some((w) => direction.test(w)) ||
    city !== 'KANSAS CITY' ||
    !/^[A-Z]{2}$/.test(state) ||
    (county && state !== 'MO') ||
    !/^\d{5}(-\d{4})?$/.test(zip) ||
    !/^64/.test(zip) ||
    /\b(UNKNOWN|NONE|TBD|NOT ASSIGNED|NULL|UNASSIGNED|UNNAMED|UNK|VACANT|TEST|NO ADDRESS|ADDRESS PENDING|NA)\b/.test(
      [street, city, unit].join(' '),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: state,
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    ...(county ? { county_name: 'Clay' } : {}),
    country_code: 'US',
  }
}

function writer({ input, writeJson, writeRelationship }, request) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  const evidence = async (title) => {
    await writeJson('source_http_request', request)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.source,
    )
    await emit('file', {
      name: title,
      original_url:
        request.url +
        '?permit_number=' +
        encodeURIComponent(request.multiValueQueryString.permit_number[0]),
    })
  }
  return { link, emit, evidence }
}

async function mapPreparedRecord(ctx) {
  const { input, readCapture } = ctx
  const request = input.captures.captures.find(
    (c) => c.name === 'source',
  )?.request
  const filter = request?.multiValueQueryString?.permit_number
  if (
    request?.method !== 'GET' ||
    request.url !== url ||
    filter?.length !== 1 ||
    Object.keys(request.multiValueQueryString).length !== 1 ||
    filter[0] !== input.captures.request_identifier
  )
    throw invalidSourceRecord;
  const a = permit(JSON.parse(await readCapture('source')), filter[0])
  const parts = /^([A-Z '-]+), MO (\d{5}(?:-\d{4})?)$/.exec(
    clean(a.main_address_line2),
  )
  if (!parts) throw Error('Missing Missouri site city or ZIP')
  if (/(?:^| )(?:UNIT|APT|STE|SUITE)\s*$/i.test(a.main_address_line1))
    throw invalidSourceRecord;
  const site = address(a.main_address_line1, parts[1], 'MO', parts[2])
  if (
    /\b(?:APT|UNIT|STE|SUITE|#)\s*[A-Z0-9-]+$/i.test(a.main_address_line1) &&
    !site.unit_identifier
  )
    throw invalidSourceRecord;
  const trade = a.permit_type.split(' - ')[1].split(' (')[0]
  const work = clean(a.work_class)
  const status = clean(a.permit_status)
  const final = a.finaled_date ? day(a.finaled_date) : null
  const issue = day(a.issue_date)
  const applied = a.application_date ? day(a.application_date) : null
  if ((applied && applied > issue) || (final && final < issue))
    throw Error('Conflicting permit dates')
  const action =
    trade === 'Demolition'
      ? 'Remove'
      : /\b(REPLACEMENT|REPLACE)\b/.test(work)
        ? 'Replacement'
        : /\bREPAIR\b/.test(work)
          ? 'Repair'
          : /\b(REMODEL|ALTERATION)\b/.test(work)
            ? 'Alteration'
            : /\bADDITION\b/.test(work)
              ? 'Addition'
              : /\bNEW\b/.test(work)
                ? 'New'
                : null
  const type =
    work === 'SWIMMING POOL'
      ? 'PoolSpaInstallation'
      : trade === 'Building'
        ? action === 'Addition'
          ? 'BuildingAddition'
          : a.permit_type.endsWith('(Residential)')
            ? 'ResidentialConstruction'
            : 'CommercialConstruction'
        : trades[trade]
  const state = /^(CANCELLED|CANCELED|VOIDED)/.test(status)
    ? 'Cancelled'
    : status === 'CLOSED' && final
      ? 'Completed'
      : status === 'ISSUED'
        ? 'Permitted'
        : status === 'HOLD'
          ? 'OnHold'
          : null
  if (input.captures.captures.length !== 1)
    throw invalidSourceRecord;
  const { link, emit, evidence } = writer(ctx, request)
  await evidence('City of Kansas City Missouri issued permit')
  await emit('property_improvement', {
    permit_number: a.permit_number,
    permit_issue_date: issue,
    application_received_date: applied,
    permit_close_date: status === 'CLOSED' ? final : null,
    completion_date: null,
    contractor_type: null,
    improvement_type: type,
    improvement_status: state,
    improvement_action: action,
  })
  await emit('normalized_address', site)
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await link('property_improvement_has_file', 'property_improvement', 'file')
  // This is a city parcel number. It is not a Clay County PARID.
  if (a.main_parcel_number && /^[1-9]\d*$/.test(a.main_parcel_number)) {
    await emit('parcel', { parcel_identifier: a.main_parcel_number })
    await emit('property', {
      parcel_identifier: a.main_parcel_number,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    })
    await link(
      'property_has_property_improvement',
      'property',
      'property_improvement',
    )
    await link(
      'parcel_has_property_improvement',
      'parcel',
      'property_improvement',
    )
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
