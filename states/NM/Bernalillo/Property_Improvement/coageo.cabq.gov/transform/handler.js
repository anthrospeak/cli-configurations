// AGIS Division, Planning Department, City of Albuquerque. City Building Permits.
const endpoint = 'https://coageo.cabq.gov/cabqgeo/rest/services/agis/City_Building_Permits/FeatureServer/0/query'

// DateIssued is a Mountain local calendar date at midnight (06 or 07 UTC).
function issued(ms) {
  if (!Number.isSafeInteger(ms) || !/^20\d\d-\d\d-\d\dT0[67]:00:00\.000Z$/.test(new Date(ms).toISOString()))
    throw Error('Expected a Mountain midnight issue date')
  return new Date(ms).toISOString().slice(0, 10)
}

function identity(p) {
  if (!Number.isSafeInteger(p.OBJECTID) || p.OBJECTID < 1 || typeof p.PermitNumber !== 'string' ||
      !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(p.PermitNumber) || !/\d/.test(p.PermitNumber))
    throw Error('Incomplete city permit identity')
  return { request_identifier: p.PermitNumber, object_id: String(p.OBJECTID), date_issued: issued(p.DateIssued) }
}

const clean = s => String(s ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const suffixes = {
  AV: 'Ave', AVE: 'Ave', AVENUE: 'Ave', BLVD: 'Blvd', BOULEVARD: 'Blvd',
  CT: 'Ct', COURT: 'Ct', CIRCLE: 'Cir', CIR: 'Cir', DR: 'Dr', DRIVE: 'Dr',
  LA: 'Ln', LANE: 'Ln', LN: 'Ln', LOOP: 'Loop', PL: 'Pl', PLACE: 'Pl',
  PARKWAY: 'Pkwy', PKWY: 'Pkwy', RD: 'Rd', ROAD: 'Rd', ST: 'St', STREET: 'St',
  TRL: 'Trl', TRAIL: 'Trl', WAY: 'Way', TER: 'Ter', TERRACE: 'Ter',
}

function parseStreet(value) {
  const line = clean(value)
  const m = /^([1-9]\d*[A-Z]?) (?:(N|E|S|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+) ([A-Z]+) (NE|NW|SE|SW)(?: (?:UNIT |APT |SUITE |STE |# ?)([A-Z0-9][A-Z0-9-]*))?$/.exec(line)
  if (!m || !suffixes[m[4]] || !/[A-Z]/.test(m[3]) ||
      /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|UNAVAILABLE|UNDEFINED|NOT PROVIDED|NOT APPLICABLE|NO NAME|UNADDRESSED|VACANT|TBD|TBA|NULL|NONE|NA|UNK|VARIOUS|MULTIPLE|PENDING|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|NO STREET|P\.? ?O\.? BOX|BLDG|APT|UNIT|SUITE|STE|LOT)\b/.test(m[3]) ||
      (m[6] && /^(?:UNKNOWN|NONE|NULL|NA|TBD|0+)$/.test(m[6])))
    throw Error('Missing or ambiguous city permit address')
  return {
    street_number: m[1], street_pre_directional_text: m[2] || null, street_name: m[3],
    street_suffix_type: suffixes[m[4]], street_post_directional_text: m[5],
    unit_identifier: m[6] || null, country_code: 'US', state_code: 'NM', county_name: 'Bernalillo',
    city_name: null, postal_code: null, plus_four_postal_code: null, route_number: null,
  }
}

function site(p) {
  const address = parseStreet(p.CalculatedAddress)
  if (clean(p.FreeFormAddress) && JSON.stringify(parseStreet(p.FreeFormAddress)) !== JSON.stringify(address))
    throw Error('Conflicting free-form and calculated permit addresses')
  const description = clean(p.WorkDescription)
  if (/\b(?:BLDG|BUILDING)\s*#?\s*\d|\b(?:APT|STE|UNIT|SUITE)\s*#/.test(description)) throw Error('Ambiguous building')
  for (const m of description.matchAll(/\b(?:STE|SUITE|APT|UNIT)\s*#?\s+([A-Z0-9-]+)\b/g)) {
    if (m[1] !== address.unit_identifier) throw Error('Ambiguous project unit')
  }
  return address
}

export async function handler({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures, request = captures[0]?.request
  const data = JSON.parse(readCaptureBytes('permit').toString())
  if (captures.length !== 1 || captures[0].name !== 'permit' || request?.url !== endpoint ||
      request.method !== 'GET' || request.multiValueQueryString?.outFields?.join() !== '*' ||
      data.error || data.exceededTransferLimit || !Array.isArray(data.features) || data.features.length !== 1)
    throw Error('Expected one complete city building permit')
  const p = data.features[0].attributes, row = identity(p)
  if (row.object_id !== request.multiValueQueryString.objectIds?.join() ||
      row.request_identifier !== input.captures.request_identifier ||
      request.multiValueQueryString.where?.join() !== "DateIssued = DATE '" + row.date_issued + "'" ||
      (p.DateEntered != null && p.DateEntered > p.DateIssued))
    throw Error('Conflicting city permit evidence')
  const address = site(p)
  const work = clean(p.TypeofWork), category = clean(p.GeneralCategory)
  const action = /\bADDITION\b/.test(work) ? 'Addition' :
    /\bNEW BUILDING\b/.test(work) ? 'New' : /\bDEMOLITION\b/.test(work) ? 'Remove' :
    /^ALTERATIONS?$/.test(work) ? 'Alteration' : /^REPAIRS?$/.test(work) ? 'Repair' : null
  const type = /\bPOOL\b/.test(work) ? 'PoolSpaInstallation' :
    action === 'Addition' ? 'BuildingAddition' : action === 'Remove' ? 'Demolition' :
    category === 'RESIDENTIAL' ? 'ResidentialConstruction' :
    category === 'COMMERCIAL' ? 'CommercialConstruction' : 'GeneralBuilding'
  const improvement = {
    permit_number: row.request_identifier, permit_issue_date: row.date_issued,
    improvement_type: type, improvement_action: action, improvement_status: 'Permitted',
    completion_date: null, contractor_type: null,
  }
  const contractor = clean(p.Contractor)
  if (contractor === 'HOMEOWNER') {
    improvement.is_owner_builder = true
    improvement.contractor_type = 'DIY'
  }
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  async function entity(name, fields) {
    await writeJson(name, fields)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await entity('property_improvement', improvement)
  await entity('normalized_address', address)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (/^[A-Z0-9& '.-]+,? (?:LLC|INC|CORP|LTD|ENTERPRISES|BUILDERS|CONSTRUCTION|CONTRACTING|ROOFING|ELECTRIC|PLUMBING|REMODELING|LANDSCAPING|WINDOWS|SUNROOMS)\.?$/.test(contractor) &&
      !/\b(?:LLC|INC|CORP|LTD)\.? /.test(contractor)) {
    await entity('company', { name: contractor, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
  }
}
