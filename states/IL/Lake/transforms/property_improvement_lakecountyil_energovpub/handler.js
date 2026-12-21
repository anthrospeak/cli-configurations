function supported(type) {
  return (
    typeof type === 'string' &&
    /^(?:(?:Minor |Non-Residential )?Building(?: Permit)?(?: \(LV\))?\s*-|Non-Residential Building|Property Alteration -|Counter Based Permit -|Incorp Structures -|Pool -|(?:New |Replacement )?Water Well Construction Permit|Well -|(?:Lake Zurich|Lindenhurst) Permit -)/i.test(
      type.trim(),
    ) &&
    !/temporary use|occupancy|license|registration|appeal|administrative|zoning verification/i.test(
      type,
    )
  )
}
const root =
  'https://lakecountyil-energovpub.tylerhost.net/apps/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  'Tyler-TenantUrl': 'home',
  'Tyler-Tenant-Culture': 'en-US',
}
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
// EnerGov detail uses UTC. Lake County observes US Central time.
function localDay(value) {
  if (!value) return null
  const t = Date.parse(value)
  const y = +value.slice(0, 4)
  if (
    !Number.isFinite(t) ||
    !/Z$/.test(value) ||
    y < 2007 ||
    new Date(t).toISOString().slice(0, 19) !== value.slice(0, 19)
  )
    throw invalidSourceRecord;
  return new Date(t - localOffset(t) * 3600000).toISOString().slice(0, 10)
}
function localOffset(t) {
  const y = new Date(t).getUTCFullYear()
  const sunday = (m, d, h) =>
    Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 8) && t < sunday(10, 1, 7) ? 5 : 6
  return hours
}

const placeholder =
  /\b(?:UNKNOWN|UNK|REDACTED|CONFIDENTIAL|UNASSIGNED|UNDETERMINED|UNDEFINED|NOT AVAILABLE|PENDING|UNAVAILABLE|UNNAMED|UNADDRESSED|TBD|TBA|NO ADDRESS|NO NAME|NO SITUS|NOT ASSIGNED|NONE|NULL|INVALID|VACANT|TEST|NA|N\/A|MULTIPLE|UNDEVELOPED|BOX|PRIVATE ROAD)\b/
function address(value, city = '') {
  const s = upper(value)
    .replace(/\./g, '')
    .replace(/\bU S HWY\b/g, 'US HWY')
  const m =
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#|UNIT |APT |SUITE |STE )\s*#?([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      s,
    )
  if (
    !m ||
    /^9{5,}/.test(m[1]) ||
    placeholder.test(s) ||
    placeholder.test(upper(city)) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(upper(city))) ||
    /^0+$/.test(m[3]) ||
    /^(?:X+|REDACTED|INVALID|PENDING|NOT ASSIGNED)$/.test(m[2])
  )
    throw Error('Missing or placeholder situs')
  const parts = m[2].split(' '),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const full = {
    AVENUE: 'AVE',
    ROAD: 'RD',
    STREET: 'ST',
    LANE: 'LN',
    DRIVE: 'DR',
    COURT: 'CT',
    CIRCLE: 'CIR',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    TRAIL: 'TRL',
    HIGHWAY: 'HWY',
    VILLAGE: 'VLG',
  }
  const suffix =
    'Ave Rd St Ln Dr Ct Cir Blvd Pl Pkwy Ter Trl Hwy Vlg Way Cv Loop Path Pass Run Trce Xing Sq Pt Aly Row Walk Rdg Grv Bnd Gln Hts'
      .split(' ')
      .find((x) => upper(x) === (full[parts.at(-1)] || parts.at(-1)))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:PLACEHOLDER|MISSING|UNLISTED|NOT PROVIDED|VARIOUS|NOT APPLICABLE)\b/.test(
      [name, upper(city)].join(' '),
    ) ||
    !/[A-Z]/.test(name) ||
    /^X+$/.test(name) ||
    /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG|TRLR|AND|OR|N|S|E|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (!suffix &&
      !/^(?:STATE|CO|COUNTY|US|IL) (?:HWY|RD|ROAD|HIGHWAY) \d+[A-Z]?$/.test(
        name,
      ))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number:
      /^(?:STATE|CO|COUNTY|US|IL) (?:HWY|RD|ROAD|HIGHWAY) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] || null,
    city_name: upper(city) || null,
    county_name: 'Lake',
    state_code: 'IL',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}
function pinFor(r) {
  const ids = [r.MainParcelNumber, r.MainAddressInfo.ParcelNumber].filter((x) =>
    clean(x),
  )
  if (
    ids.some((x) => typeof x !== 'string' || !/^(?!0{10}$)\d{10}$/.test(x)) ||
    new Set(ids).size > 1
  )
    throw Error('Invalid or conflicting Lake PIN')
  return ids[0]
}
function permitSite(r) {
  const a = r.MainAddressInfo
  if (
    !a ||
    a.AddressType !== 'Location' ||
    a.AddressProtected !== false ||
    (clean(a.Country) && !/^(US|USA|UNITED STATES)$/.test(upper(a.Country))) ||
    !/^[1-9]\d*[A-Z]?$/.test(upper(a.AddressLine1)) ||
    !clean(a.AddressLine2) ||
    /^(?:UNKNOWN|TEST|NONE|N-A|N\/A|TBD|UNASSIGNED|MISSING|PLACEHOLDER)$/.test(
      upper(a.AddressLine2),
    ) ||
    a.GeneralDelivery ||
    a.POBox ||
    a.Station ||
    a.ATTN ||
    a.CompSite ||
    a.RuralRoute ||
    clean(a.AddressLine3) ||
    upper(a.State) !== 'IL' ||
    (a.County && !/^LAKE( COUNTY)?$/.test(upper(a.County))) ||
    (!clean(a.City) && !pinFor(r)) ||
    [a.PreDirection, a.PostDirection].some(
      (x) => clean(x) && !/^(N|S|E|W|NE|NW|SE|SW)$/.test(upper(x)),
    )
  )
    throw invalidSourceRecord;
  const line = [
    a.AddressLine1,
    a.PreDirection,
    a.AddressLine2,
    a.StreetType,
    a.PostDirection,
  ]
    .map(clean)
    .filter(Boolean)
    .join(' ')
  const unit = upper(a.UnitOrSuite)
  const printed = upper(r.MainAddress).replace(/,/g, '')
  const label = upper(
    [
      line,
      unit ? 'Unit/Suite: ' + unit : '',
      a.City,
      a.State,
      a.PostalCode,
    ].join(' '),
  )
  if (!printed || printed !== label) throw Error('Conflicting permit location')
  const id = unit.replace(/^(?:UNIT |APT |SUITE |STE |#)/, '')
  const result = address(line, a.City)
  if (unit) {
    if (
      !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(id) ||
      placeholder.test(id) ||
      /^X+$/.test(id) ||
      (result.unit_identifier && result.unit_identifier !== id)
    )
      throw invalidSourceRecord;
    result.unit_identifier = id
  }
  if (clean(a.PostalCode)) {
    const zip = /^(600(?!00)\d\d)(?:-?(\d{4}))?$/.exec(clean(a.PostalCode))
    if (!zip) throw Error('Invalid Lake County postal code')
    result.postal_code = zip[1]
    result.plus_four_postal_code = zip[2] && zip[2] !== '0000' ? zip[2] : null
  }
  return result
}
function classification(r) {
  const type = upper(r.PermitType),
    desc = upper(r.Description),
    work = upper(r.WorkClassName)
  const subject = [type, work].join(' ')
  const mappings = [
    [/DEMOLITION/, 'Demolition'],
    [/GAS LINE|GAS PIPING/, 'GasInstallation'],
    [/ELECTRICAL|GENERATOR/, 'Electrical'],
    [/MECHANICAL|HVAC/, 'MechanicalHVAC'],
    [/PLUMBING/, 'Plumbing'],
    [/FIRE ALARM|SPRINKLER|FIRE SUPPRESSION/, 'FireProtectionSystem'],
    [/ROOFING|RE-?ROOF/, 'Roofing'],
    [/POOL|SPA INSTALL/, 'PoolSpaInstallation'],
    [/FENC(E|ING)/, 'Fencing'],
    [/SOLAR/, 'Solar'],
    [/WELL/, 'WellPermit'],
    [/IRRIGATION/, 'LandscapeIrrigation'],
    [/BUILDING ADDITION/, 'BuildingAddition'],
    [/NON-RESIDENTIAL|BUILDING|INCORP STRUCTURES/, 'GeneralBuilding'],
    [/RESIDENTIAL/, 'ResidentialConstruction'],
    [/PROPERTY ALTERATION/, 'SiteDevelopment'],
  ]
  const improvement_type =
    mappings.find(([pattern]) => pattern.test(subject))?.[1] || null
  const improvement_action = /DEMOLITION/.test(subject)
    ? 'Remove'
    : /REPLACEMENT|REPLACE |RE-?ROOF/.test(subject + ' ' + desc)
      ? 'Replacement'
      : /REPAIR/.test(subject)
        ? 'Repair'
        : /\bADDITION\b/.test(subject) ||
            /\bADDING TO (?:AN? )?EXISTING\b/.test(desc)
          ? 'Addition'
          : /NEW |NEW CONSTRUCTION/.test(subject)
            ? 'New'
            : /ALTERATION/.test(subject)
              ? 'Alteration'
              : null
  return { improvement_type, improvement_action }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [capture] = input.captures.captures
  const request = capture?.request,
    id = request?.json?.EntityId
  if (
    input.captures.captures.length !== 1 ||
    request?.url !== root + 'permits/permitdetail' ||
    request.method !== 'POST' ||
    request.json?.ModuleId !== 1 ||
    Object.keys(request.json).sort().join() !== 'EntityId,ModuleId' ||
    !guid.test(id) ||
    !input.capture_documents?.[capture.name]
  )
    throw invalidSourceRecord;
  const payload = JSON.parse(await readCapture(capture.name))
  const r = payload.Result
  if (
    payload.Success !== true ||
    r?.IsLoggedIn ||
    !r?.PermitType ||
    r?.HasAuthorizedContact ||
    r?.PermitId?.toLowerCase() !== id.toLowerCase() ||
    r.Issued !== true ||
    !r.IssueDate ||
    !/^[-A-Z0-9.]+ *$/i.test(r.PermitNumber || '') ||
    !supported(r.PermitType)
  )
    throw invalidSourceRecord;
  const issued = localDay(r.IssueDate)
  const tick = Date.parse(r.IssueDate)
  const local = tick - localOffset(tick) * 3600000
  if (
    capture.name !==
    'permit-' +
      id.toLowerCase() +
      '-' +
      r.PermitNumber.trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-') +
      '-' +
      local
  )
    throw invalidSourceRecord;
  const site = permitSite(r)
  const described = [
    ...upper(r.Description).matchAll(
      /\b(?:UNIT|SUITE|APT|STE)\s*#\s*([A-Z0-9-]+)/g,
    ),
  ]
  if (described.some((m) => m[1] !== site.unit_identifier))
    throw invalidSourceRecord;
  const pin = pinFor(r)
  const applied = localDay(r.ApplyDate),
    closed = localDay(r.FinalizeDate)
  if ((applied && applied > issued) || (closed && closed < issued))
    throw Error('Inconsistent permit dates')
  // Closed dates do not certify that the physical work was completed.
  const status =
    {
      COMPLETE: 'Completed',
      COMPLETED: 'Completed',
      ISSUED: 'Permitted',
      CANCELLED: 'Cancelled',
      'ON HOLD': 'OnHold',
      'IN PROGRESS': 'InProgress',
    }[upper(r.PermitStatus)] || null
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  // Restore public tenant routing headers omitted by Elephant from the source manifest.
  await writeJson('source_http_request', {
    ...request,
    headers: { ...request.headers, ...tenant },
  })
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[capture.name],
  )
  const improvement = 'property_improvement'
  await emit(improvement, {
    permit_number: clean(r.PermitNumber),
    permit_issue_date: issued,
    ...(applied ? { application_received_date: applied } : {}),
    ...(closed ? { permit_close_date: closed } : {}),
    ...classification(r),
    improvement_status: status,
    contractor_type: null,
    completion_date: null,
  })
  await emit('normalized_address', site)
  await link(
    'property_improvement_has_address',
    improvement,
    'normalized_address',
  )
  if (pin) {
    await emit('parcel', { parcel_identifier: pin })
    await link('parcel_has_property_improvement', 'parcel', improvement)
    await emit('property', {
      parcel_identifier: pin,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    })
    await link('property_has_property_improvement', 'property', improvement)
  }
  await emit('file', {
    document_type: 'BuildingPermit',
    name: clean(r.PermitNumber) + ' ' + r.PermitType,
    original_url:
      'https://lakecountyil-energovpub.tylerhost.net/apps/selfservice#/permit/' +
      r.PermitId,
  })
  await link('property_improvement_has_file', improvement, 'file')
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
