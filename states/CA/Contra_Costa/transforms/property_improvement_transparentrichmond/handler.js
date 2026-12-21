const url = 'https://www.transparentrichmond.org/resource/tkbh-qmdj.json'
// Permit TRAK also contains inspections, applications, estimates and plan checks.
const types = ['BLDG', 'BLD2', 'BLD FURNACE CHANGE OUT']
for (const use of ['RESIDENTIAL', 'COMMERCIAL', 'INDUSTRIAL'])
  for (const trade of ['', 'ELC ', 'MCH ', 'PLM ']) types.push('BLD ' + trade + use)
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s
  )
    throw invalidSourceRecord;
  return s
}
function fieldDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\dT00:00:00\.000$/.test(s))
    throw Error('Invalid permit timestamp')
  return date(s.slice(0, 10))
}
function validNumber(value) {
  return (
    typeof value === 'string' && /^[A-Z0-9]+(?:[-.][A-Z0-9]+)*$/.test(value) && !/^0+$/.test(value)
  )
}
function record(rows, number) {
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    rows[0].permit_no !== number ||
    !validNumber(number) ||
    !types.includes(rows[0].type) ||
    !rows[0].issued
  )
    throw invalidSourceRecord;
  return rows[0]
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const missing =
  /^(?:[0 -]+|UNK(?:NOWN)?|N\/?A|NULL|NONE|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|NO (?:ADDRESS|SITUS|STREET)|UNASSIGNED|UNNAMED|VACANT|TBD|VARIOUS|UNDISCLOSED|REDACTED|WITHHELD|NOT PROVIDED|NO SITE ADDRESS)$/
function address(number, name, suffix, unit, city, zip, plus) {
  if (
    !/^[1-9]\d*(?:-\d+| [13]\/[24]|[A-Z])?$/.test(number) ||
    !/[A-Z]/.test(name) ||
    missing.test(name) ||
    /^(?:P\.?\s*O\.? BOX|POST OFFICE BOX|GENERAL DELIVERY)\b|#|\b(?:UNIT|APT|STE|SUITE)\b/.test(
      name,
    ) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    missing.test(city) ||
    (unit && (missing.test(unit) || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))) ||
    (zip && !/^9[0-5]\d{3}$/.test(zip)) ||
    (plus && (!zip || !/^\d{4}$/.test(plus)))
  )
    throw invalidSourceRecord;
  const words = name.split(' ')
  const pre = words.length > 1 && /^(?:N|E|S|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : null
  return {
    street_number: number,
    street_name: words.join(' '),
    street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    street_pre_directional_text: pre,
    street_post_directional_text: null,
    unit_identifier: unit || null,
    city_name: city,
    county_name: 'Contra Costa',
    state_code: 'CA',
    postal_code: zip || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
    country_code: 'US',
    route_number: null,
  }
}
function workSite(r) {
  const match =
    /^([1-9]\d*(?:-\d+|[A-Z])?) ([A-Z0-9 .'\-]+?) ([A-Z]+)(?: (?:# ?|APT |UNIT |STE )([A-Z0-9-]+))?$/.exec(
      clean(r.site_address),
    )
  if (!match) throw Error('Unrecognized Richmond work site')
  const [, number, name, rawSuffix, unit = ''] = match
  const suffix =
    {
      STREET: 'ST',
      AVENUE: 'AVE',
      BOULEVARD: 'BLVD',
      DRIVE: 'DR',
      LANE: 'LN',
      ROAD: 'RD',
      COURT: 'CT',
      PARKWAY: 'PKWY',
      PLACE: 'PL',
    }[rawSuffix] || rawSuffix
  if (
    !/^(?:AVE|ST|DR|RD|LN|CT|BLVD|CIR|TER|PL|PKWY|WAY|SQ|HWY|TRL|PLZ|LOOP|PT|PATH|WALK|CMN|CV|XING|VIS|VW|HL|RDG|CTR|PARK)$/.test(
      suffix,
    )
  )
    throw Error('Ambiguous suffix or unit')
  if (
    (r.site_number && clean(r.site_number) !== number) ||
    (r.site_streetname &&
      ![name, name + ' ' + rawSuffix, name + ' ' + suffix].includes(clean(r.site_streetname)))
  )
    throw Error('Conflicting street details')
  const legalUnit = /\bU(?:NIT )?(\d+)\b/.exec(clean(r.site_description))?.[1]
  if (legalUnit && (!unit || legalUnit.replace(/^0+/, '') !== unit.replace(/^0+/, '')))
    throw invalidSourceRecord;
  const city = clean(r.site_city),
    postal = /^(9480[1-6])(?:-(\d{4}))?$/.exec(clean(r.site_zip))
  if (city !== 'RICHMOND' || (r.site_zip && !postal))
    throw Error('Missing or conflicting Richmond situs')
  return address(number, name, suffix, unit, city, postal?.[1], postal?.[2])
}
function improvement(r) {
  const sub = clean(r.subtype),
    scope = clean(r.description)
  const category =
    sub + ' ' + r.type + (/\b(?:WINDOWS?|DOORS?) REPLACEMENTS?\b/.test(scope) ? ' WINDOW' : '')
  const type =
    [
      [/SOLAR|PHOTOVOLTAIC/, 'Solar'],
      [/REROOF|RE-ROOF|ROOFING/, 'Roofing'],
      [/WINDOW|DOOR REPLACEMENT/, 'ExteriorOpeningsAndFinishes'],
      [/DEMOLITION/, 'Demolition'],
      [/FENCE/, 'Fencing'],
      [/POOL|SPA\b/, 'PoolSpaInstallation'],
      [/WATER HEATER|BLD PLM/, 'Plumbing'],
      [/BLD ELC|ELECTRICAL/, 'Electrical'],
      [/BLD MCH|FURNACE|HVAC/, 'MechanicalHVAC'],
      [/ADDITION/, 'BuildingAddition'],
      [/BLD RESIDENTIAL/, 'ResidentialConstruction'],
      [/BLD COMMERCIAL/, 'CommercialConstruction'],
    ].find(([re]) => re.test(category))?.[1] || 'GeneralBuilding'
  const action = [
    [/\bREPLAC(?:E|EMENTS?|ING)\b|REROOF|CHANGE OUT/, 'Replacement'],
    [/\bTENANT-IMP|\bREMODEL\b/, 'Alteration'],
    [/^REPAIRS?\b/, 'Repair'],
    [/\bADDITION\b/, 'Addition'],
    [/\bDEMOLITION\b/, 'Remove'],
    [/^NEW\b/, 'New'],
  ].find(([re]) => re.test(scope) || re.test(sub))?.[1]
  const status =
    {
      FINALED: 'Completed',
      ISSUED: 'Permitted',
      CANCELLED: 'Cancelled',
      VOID: 'Cancelled',
      HOLD: 'OnHold',
      WITHDRAWN: 'Cancelled',
    }[r.status] || null
  const applied = r.applied ? fieldDate(r.applied) : null,
    issued = fieldDate(r.issued),
    closed = r.finaled ? fieldDate(r.finaled) : null
  if ((applied && applied > issued) || (closed && closed < issued))
    throw Error('Inconsistent permit timeline')
  const value = {
    permit_number: r.permit_no,
    improvement_type: type,
    improvement_status: status,
    application_received_date: applied,
    permit_issue_date: issued,
    permit_close_date: closed,
    completion_date: null,
    contractor_type: null,
  }
  if (action) value.improvement_action = action
  if (/^\d+(?:\.\d{1,2})?$/.test(r.fees_charged)) value.fee = Number(r.fees_charged)
  return value
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures[0]?.request
  const number = input.captures.request_identifier
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    req.method !== 'GET' ||
    req.url !== url ||
    Object.keys(req.multiValueQueryString).length !== 1 ||
    req.multiValueQueryString.permit_no?.length !== 1 ||
    req.multiValueQueryString.permit_no[0] !== number
  )
    throw invalidSourceRecord;
  const r = record(JSON.parse(await readCapture('permit')), number)
  const site = workSite(r)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const source = 'source_http_request'
  await writeJson(source, req)
  await link('source_http_request_has_source_document', source, input.capture_documents.permit)
  async function entity(name, data) {
    await writeJson(name, data)
    await link(name + '_has_source_http_request', name, source)
  }
  await entity('property_improvement', improvement(r))
  await entity('normalized_address', site)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await entity('file', {
    name: 'Richmond Permit TRAK ' + number,
    document_type: 'BuildingPermit',
    original_url: url + '?permit_no=' + number,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  const id = clean(r.site_apn)
  if (id && !/^0+$/.test(id)) {
    if (!/^\d{9}$/.test(id)) throw invalidSourceRecord;
    const property = {
      parcel_identifier: id,
      property_type:
        site.unit_identifier && /\bU\d+\b/.test(r.site_description) ? 'Unit' : 'LandParcel',
      property_legal_description_text: missing.test(clean(r.site_description))
        ? null
        : r.site_description || null,
    }
    const subdivision =
      clean(r.site_subdivision) ||
      /^([A-Z0-9 .#'-]+?) (?:PR )?(?:LOTS?|LTS) \d/.exec(clean(r.site_description))?.[1] ||
      /^(T\d+) L\d+ U\d+$/.exec(clean(r.site_description))?.[1]
    if (subdivision && !missing.test(subdivision)) property.subdivision = subdivision
    if (/ (RESIDENTIAL|COMMERCIAL|INDUSTRIAL)$/.test(r.type)) {
      const use = r.type.split(' ').pop()
      property.property_usage_type = use[0] + use.slice(1).toLowerCase()
    }
    await entity('property', property)
    await entity('parcel', { parcel_identifier: id })
    await link('property_has_property_improvement', 'property', 'property_improvement')
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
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
