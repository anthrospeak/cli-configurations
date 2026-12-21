const layer =
  'https://services5.arcgis.com/A5C0MR9xfkxVRwat/arcgis/rest/services/Commercial_Permits_2015_to_2024/FeatureServer/6/query'
function identity(r) {
  if (
    !Number.isSafeInteger(r?.OBJECTID) ||
    r.OBJECTID < 1 ||
    typeof r.Permit !== 'string' ||
    !/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(r.Permit)
  )
    throw invalidSourceRecord;
  return { OBJECTID: String(r.OBJECTID), Permit: r.Permit }
}
function where(row) {
  return 'OBJECTID=' + row.OBJECTID + " AND Permit='" + row.Permit + "' AND Issued_Date IS NOT NULL"
}
function record(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  identity(r)
  // Issued_Date, YearIssue and MonthIssue all store the publication's full UTC date.
  if (
    !r.Address?.trim() ||
    !Number.isSafeInteger(r.Issued_Date) ||
    r.Issued_Date <= 0 ||
    r.Issued_Date % 86400000 !== 0 ||
    [r.YearIssue, r.MonthIssue].some((x) => x != null && x !== r.Issued_Date) ||
    (r.IssueMonth != null && r.IssueMonth !== new Date(r.Issued_Date).getUTCMonth() + 1)
  )
    throw invalidSourceRecord;
  return r
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const placeholder =
  /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNDEFINED|UNADDRESSED|VACANT|TBA|UNNAMED|NONE|NULL|TBD|NA|N\/A|NOT (?:AVAILABLE|ASSIGNED)|NO ADDRESS|TEST|INVALID|MULTIPLE|VARIOUS|REDACTED|WITHHELD|PENDING|NOT APPLICABLE|NO STREET|NO NAME|UNDEVELOPED|TO BE DETERMINED|UNK|UNLISTED|UNSPECIFIED|NOT PROVIDED|P\.?\s*O\.? BOX)\b/
function address(street, unit, city, zip, state = 'TN', county = 'Rutherford') {
  const suffixes = {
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
    RUN: 'Run',
    PLZ: 'Plz',
    PLAZA: 'Plz',
    PASS: 'Pass',
    PATH: 'Path',
    RDG: 'Rdg',
    RIDGE: 'Rdg',
    BND: 'Bnd',
    BEND: 'Bnd',
    TRCE: 'Trce',
    TRACE: 'Trce',
  }
  if ([street, city, unit].some((v) => placeholder.test(clean(v)))) throw invalidSourceRecord;
  const parts = clean(street).replace(/\./g, '').split(' ')
  const number = parts.shift(),
    direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const post = parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes[parts.pop()]
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const postal = /^(\d{5})(?:-?(\d{4}))?$/.exec(clean(zip))
  if (
    !/^[0-9]+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    !suffix ||
    !/[A-Z0-9]/.test(parts.join('')) ||
    parts.some(
      (p) => direction.test(p) || !/^[-A-Z0-9']+$/.test(p) || /^(?:UNIT|SUITE|STE|APT|BLDG)$/.test(p),
    ) ||
    (unit && (!/^[A-Z0-9]+$/.test(unit) || /^0+$/.test(unit))) ||
    (city !== null && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip !== null && (!postal || /^(00000|99999)$/.test(postal[1]))) ||
    !/^[A-Z]{2}$/.test(state)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    ...(county ? { county_name: county } : {}),
    city_name: city,
    postal_code: postal?.[1] ?? null,
    plus_four_postal_code: postal?.[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: unit || null,
    route_number: null,
  }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request
  if (captures.length !== 1 || captures[0].name !== 'permit' || req.url !== layer || req.method !== 'GET')
    throw invalidSourceRecord;
  const r = record(JSON.parse(await readCapture('permit')))
  const filter = where(identity(r))
  const q = req.multiValueQueryString
  if (q?.where?.length !== 1 || q.where[0] !== filter) throw Error('Conflicting permit number or object ID')
  const unit = clean(r.UnitNbr),
    type = clean(r.UnitType)
  if ((type && !unit) || (unit && !/^(?:STE|SUITE|APT|UNIT|BLDG)?$/.test(type)) || (unit && r.NbrUnits > 1))
    throw invalidSourceRecord;
  // This geocoded archive publishes a street and separate unit columns only.
  const situs = address(r.Address, unit, null, null)
  const description = clean(r.Project_Name) + ' ' + clean(r.Description)
  const references = [...description.matchAll(/\b(?:SUITE|STE|UNIT|APT)\s*#?\s+([A-Z0-9-]+)\b/g)]
  if (references.some((match) => match[1] !== unit))
    throw invalidSourceRecord;
  const work = {
    permit_number: r.Permit,
    permit_issue_date: new Date(r.Issued_Date).toISOString().slice(0, 10),
    improvement_status: 'Permitted',
    improvement_type: 'CommercialConstruction',
    completion_date: null,
    contractor_type: null,
  }
  if (/\bNEW (?:CONSTRUCTION|CONSTR?\b|BUILDING)/.test(description)) work.improvement_action = 'New'
  else if (/\bADDITION\b/.test(description)) work.improvement_action = 'Addition'
  else if (/\b(?:ALTERATION|REMODEL|BUILDOUT)\b/.test(description)) work.improvement_action = 'Alteration'
  if (r.FeesPaid != null) {
    if (!Number.isFinite(r.FeesPaid) || r.FeesPaid < 0) throw Error('Invalid fee')
    work.fee = r.FeesPaid
  }
  // Company_Name has no defined role. Neither the valuation nor the number
  // of units in this project establishes a fee or a property identifier.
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
  await entity('property_improvement', work)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  const url =
    layer +
    '?f=json&where=' +
    encodeURIComponent(filter).replace(/'/g, '%27') +
    '&outFields=%2A&returnGeometry=true&outSR=4326'
  await entity('file', { name: 'Murfreesboro commercial permit ' + r.Permit, original_url: url })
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
