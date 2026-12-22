const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const suffix = {
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  ST: 'St',
  STREET: 'St',
  LN: 'Ln',
  LANE: 'Ln',
  CT: 'Ct',
  COURT: 'Ct',
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  PL: 'Pl',
  PLACE: 'Pl',
  CV: 'Cv',
  COVE: 'Cv',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  PIKE: 'Pike',
  TER: 'Ter',
  TERRACE: 'Ter',
  TRL: 'Trl',
  TRAIL: 'Trl',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  PT: 'Pt',
  POINT: 'Pt',
  SQ: 'Sq',
  SQUARE: 'Sq',
  XING: 'Xing',
  CROSSING: 'Xing',
  WALK: 'Walk',
  LOOP: 'Loop',
  TRCE: 'Trce',
  TRACE: 'Trce',
  PASS: 'Pass',
  ALY: 'Aly',
  ALLEY: 'Aly',
  RUN: 'Run',
  RDG: 'Rdg',
  RIDGE: 'Rdg',
  PARK: 'Park',
  GRV: 'Grv',
  GROVE: 'Grv',
}
function address(street, city, state, zip, unit = null) {
  const placeholder =
    /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNDEFINED|UNADDRESSED|VACANT|TBA|UNNAMED|NONE|NULL|TBD|NA|N\/A|NOT (?:AVAILABLE|ASSIGNED)|NO ADDRESS|TEST|INVALID)\b/
  if (
    [street, city, unit].some((v) => placeholder.test(clean(v))) ||
    (clean(unit) && !/^[A-Z0-9]+(?:[- ]?[A-Z0-9]+)*$/.test(clean(unit)))
  )
    throw invalidSourceRecord;
  const parts = clean(street).replace(/\./g, '').split(' ')
  const number = parts.shift()
  const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const post = parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  // Broadway is the named street. It has no separate suffix.
  const broadway = parts.length === 1 && parts[0] === 'BROADWAY'
  const type = broadway ? null : suffix[parts.pop()]
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(zip))
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    (!type && !broadway) ||
    !parts.length ||
    !postal ||
    /^(?:00000|99999)$/.test(postal[1]) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(parts.join(' ')) ||
    !/^[A-Z][A-Z '-]+$/.test(clean(city)) ||
    !/^[A-Z]{2}$/.test(clean(state))
  )
    throw invalidSourceRecord
  return {
    country_code: 'US',
    state_code: clean(state),
    city_name: clean(city),
    postal_code: postal[1],
    plus_four_postal_code: postal[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: parts.join(' '),
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: clean(unit) || null,
    route_number: null,
  }
}
function site(r, zip) {
  if (r.State !== 'TN') throw Error('Invalid permit state')
  const street = clean(r.Address)
  // Numeric units can follow a postdirectional, e.g. "8TH AVE S 102 A".
  const match = /^(.+?) (?:UNIT |APT |STE |#)?(\d+[A-Z]?(?: [A-Z])?)$/.exec(street)
  const unit = match?.[2] ?? null
  const legalUnit = /^UNIT (\d+[A-Z]?)\b/.exec(clean(r.Subdivision_Lot))
  if (unit && legalUnit && unit !== legalUnit[1]) throw invalidSourceRecord;
  return {
    ...address(match ? match[1] : street, r.City, r.State, zip, unit),
    county_name: 'Davidson',
  }
}

// Convert UTC epoch times to local calendar dates, including DST transitions.
function localDate(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) throw Error('Invalid Metro permit date')
  const y = new Date(ms).getUTCFullYear()
  const sunday = (month, day, hour) =>
    Date.UTC(y, month, day + ((7 - new Date(Date.UTC(y, month, day)).getUTCDay()) % 7), hour)
  const summer = ms >= sunday(2, 8, 8) && ms < sunday(10, 1, 7)
  return new Date(ms - (summer ? 5 : 6) * 3600000).toISOString().slice(0, 10)
}
function category(kind) {
  if (/PLUMBING/.test(kind)) return 'Plumbing'
  if (/ELECTRICAL/.test(kind)) return 'Electrical'
  if (/GAS\s*\/\s*MECH|HVAC/.test(kind)) return 'MechanicalHVAC'
  if (/DEMOLITION/.test(kind)) return 'Demolition'
  if (/ADDITION/.test(kind)) return 'BuildingAddition'
  if (/RESIDENTIAL/.test(kind)) return 'ResidentialConstruction'
  if (/COMMERCIAL/.test(kind)) return 'CommercialConstruction'
  return /BUILDING/.test(kind) ? 'GeneralBuilding' : null
}
function action(kind, work) {
  if (/DEMOLITION/.test(kind)) return 'Remove'
  if (/ADDITION/.test(kind)) return 'Addition'
  if (/ - NEW$/.test(kind)) return 'New'
  if (/CHANGE OUT/.test(kind) || /^REPLAC(?:E|ING)/.test(work)) return 'Replacement'
  if (/^REPAIR\b/.test(work)) return 'Repair'
  if (/REHAB|TENANT FINISH/.test(kind) || /\b(?:REMODEL|RENOVATIONS?|RELOCATE)\b/.test(work))
    return 'Alteration'
  return null
}
function checkRows(data, oid) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) || !data.features.length)
    throw invalidSourceRecord;
  const first = data.features[0].attributes
  for (const { attributes: row } of data.features.slice(1)) {
    // Additional contacts can repeat an otherwise identical permit.
    for (const key of new Set([...Object.keys(first), ...Object.keys(row)])) {
      if (key !== oid && key !== 'Contact' && row[key] !== first[key])
        throw invalidSourceRecord;
    }
  }
  return first
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'permit') throw invalidSourceRecord;
  const req = captures[0].request
  const base = 'https://services2.arcgis.com/HdTo6HJqh92wn4D8/arcgis/rest/services/'
  const trade = req.url === base + 'Trade_Permits_View/FeatureServer/0/query'
  const data = JSON.parse(await readCapture('permit'))
  if (!trade && req.url !== base + 'Building_Permits_Issued_2/FeatureServer/0/query')
    throw Error('Unexpected Metro permit layer')
  const r = checkRows(data, trade ? 'OBJECTID' : 'ObjectId')
  const number = trade ? 'PermitNumber' : 'Permit__'
  const tracking = trade ? 'IVR_Trk' : 'IVR_Trk_'
  const where =
    number +
    "='" +
    r[number] +
    "' AND " +
    tracking +
    '=' +
    r[tracking] +
    " AND Parcel='" +
    r.Parcel +
    "' AND Date_Issued IS NOT NULL"
  const query = req.multiValueQueryString
  if (
    query?.where?.length !== 1 ||
    query.where[0] !== where ||
    typeof r[number] !== 'string' ||
    !/^[A-Z0-9-]{5,24}$/.test(r[number]) ||
    !Number.isSafeInteger(r[tracking]) ||
    r[tracking] < 1 ||
    typeof r.Parcel !== 'string' ||
    !/^(?:\d{5}[A-Z0-9]{6,10}|RIGHT-OF-WAY)$/.test(r.Parcel)
  )
    throw invalidSourceRecord;
  if (!clean(r.Address) || !clean(r.City) || r.State !== 'TN' || !clean(trade ? r.Zip : r.ZIP))
    throw invalidSourceRecord
  const situs = site(r, trade ? r.Zip : r.ZIP)
  const issued = localDate(r.Date_Issued)
  const applied = r.Date_Entered == null ? null : localDate(r.Date_Entered)
  if (applied && applied > issued) throw Error('Permit issued before application')
  const kind = clean(r.Permit_Type_Description)
  const record = {
    permit_number: r[number],
    application_received_date: applied,
    permit_issue_date: issued,
    improvement_type: category(kind),
    improvement_action: action(kind, clean(r.Purpose).split(/-{5,}/).at(-1).trim()),
    improvement_status: trade
      ? ({
          DONE: 'Completed',
          ISSUED: 'Permitted',
          CANCELLED: 'Cancelled',
          VOID: 'Cancelled',
          HOLD: 'OnHold',
        }[clean(r.Case_Status)] ?? null)
      : 'Permitted',
    completion_date: null,
    // Metro identifies a contact, which does not establish the contractor.
    // Contract and construction values do not establish the permit fee.
    contractor_type: null,
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  async function entity(name, value) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  if (input.capture_documents?.permit)
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.permit,
    )
  await entity('normalized_address', situs)
  await entity('property_improvement', record)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  const url = req.url + '?where=' + encodeURIComponent(where).replace(/'/g, '%27') + '&outFields=%2A&f=json'
  await entity('file', { name: 'Metro Codes permit ' + r[number], original_url: url })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  if (r.Parcel !== 'RIGHT-OF-WAY') {
    await entity('parcel', { parcel_identifier: r.Parcel })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    const legal = clean(r.Subdivision_Lot)
    const property = {
      parcel_identifier: r.Parcel,
      property_type: 'LandParcel',
      property_legal_description_text: r.Subdivision_Lot || null,
    }
    const lot = /^LOT \d+[A-Z]? (?:BLK \w+ )?(?:SEC \d+ )?(.+)$/.exec(legal)
    if (lot && !/\b(?:PT|LOT|LOTS|TRACT|SEC|PH|REV)\b/.test(lot[1])) property.subdivision = lot[1]
    await entity('property', property)
    await link('property_has_property_improvement', 'property', 'property_improvement')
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
