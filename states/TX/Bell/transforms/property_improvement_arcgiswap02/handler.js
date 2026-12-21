// Temple stores permits in annual layers by fiscal year (October through September).
const service = 'https://arcgiswap02.ci.temple.tx.us/arcgiswap02/rest/services/PermitStatus/MapServer/'
const layers = { 2021: 5, 2022: 4, 2023: 3, 2024: 2, 2025: 1, 2026: 9, 2027: 10 }
const day = ms => new Date(ms).toISOString().slice(0, 10)
const fiscal = date => Number(date.slice(0, 4)) + (date.slice(5, 7) >= '10' ? 1 : 0)
const endpoint = year => service + layers[year] + '/query'
const valid = id => typeof id === 'string' && /^FY-\d{2}-[1-9]\d*-[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(id)
const states = {
  'Approved (Issued) - AP': 'Permitted', 'Closed - Approved - CL-AP': 'Completed',
  'Closed - Certificate of Occupancy': 'Completed', 'Closed - Building Final': 'Completed',
  'Closed - Final Inspection': 'Completed',
}
function rows(data, year) {
  if (!layers[year] || data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map(({ attributes: a }) => {
    if (!valid(a?.Permit) || Number(a.Permit.slice(3, 5)) !== year % 100 || a.Fiscal_Year !== year ||
        !Number.isSafeInteger(a.Application_Date) || fiscal(day(a.Application_Date)) !== year)
      throw invalidSourceRecord;
    return a
  })
}
function checked(data, id) {
  if (!valid(id)) throw invalidSourceRecord;
  const records = rows(data, 2000 + Number(id.slice(3, 5)))
  const first = records[0]
  if (!first || !Object.hasOwn(states, first.Status) || records.some(a =>
    a.Permit !== id || a.Application_Date !== first.Application_Date || a.Type !== first.Type ||
    a.Status !== first.Status || a.Contractor !== first.Contractor || a.Description !== first.Description ||
    (a.Last_Update != null && (!Number.isSafeInteger(a.Last_Update) || a.Last_Update < a.Application_Date))))
    throw invalidSourceRecord;
  // Some records occur twice, with and without an explicit city and ZIP.
  // Keep the fuller address only if the entire street and unit agree.
  const addresses = records.map(a => (a.Address ?? '').trim().toUpperCase().replace(/\s+/g, ' '))
  const full = addresses.find(s => s.includes(',')) || addresses[0]
  const street = full.split(',')[0]
  if (!street || addresses.some(s => s !== full && s !== street))
    throw invalidSourceRecord;
  return { record: first, address: full }
}

function situs(line) {
  const match = /^([1-9]\d*[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9][A-Z0-9 .'-]*?) (DR|RD|AVE|CV|ST|BLVD|CT|HWY|LN|LOOP|PL|PKWY|TRL|CIR|WAY|TER|RUN|PASS|XING|SQ|BND|TRCE|PATH|PARK|PT|WALK|GLN|VW|CRK)(?: ([NS][EW]?|[EW]))?(?: (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9]+(?:-[A-Z0-9]+)*))?(?:, (TEMPLE) TX (\d{5})(?:-(\d{4}))?)?$/.exec(line)
  if (!match || !/[A-Z]/.test(match[3]) || /\b(?:UNIT|APT|STE|SUITE|BLDG|[NS][EW]?|[EW]|P\.?O\.? BOX)\b/.test(match[3]) ||
      /\b(?:TBD|NONE|NULL|UNK|UNKNOWN|UNNAMED|UNASSIGNED|INVALID|VACANT|PENDING|UNAVAILABLE|REDACTED|CONFIDENTIAL|NO ADDRESS|NOT ASSIGNED|X+)\b/.test(line) ||
      /^0+$/.test(match[6]) || /^(00000|99999)$/.test(match[8]))
    throw invalidSourceRecord;
  const [, number, pre, street, suffix, post, unit, city, zip, plus] = match
  return { country_code: 'US', state_code: 'TX', county_name: 'Bell', city_name: city || null,
    postal_code: zip || null, plus_four_postal_code: plus || null, street_number: number,
    street_name: street, street_pre_directional_text: pre || null, street_post_directional_text: post || null,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(), unit_identifier: unit || null, route_number: null }
}

function improvement(a) {
  const kind = (a.Type ?? '').trim()
  const types = [
    [/^(Residential|Commercial) Roofing$/, 'Roofing'],
    [/^Plumbing Irrigation$/, 'LandscapeIrrigation'],
    [/^Plumbing (Repair\/Replace|Water Heater)$/, 'Plumbing'],
    [/^(Electric (Service Upgrade|Repair\/Replace)|Residential (Battery|Generator))$/, 'Electrical'],
    [/^Mechanical Repair\/Replace$/, 'MechanicalHVAC'],
    [/^Building Solar Panels$/, 'Solar'],
    [/^(Commercial|Residential) Fence$/, 'Fencing'],
    [/^Pool\/Spa$/, 'PoolSpaInstallation'],
    [/^(Fire (Alarm System|Sprinkler System( with Pump)?|Suppression Hood)|Underground Fire Line)$/, 'FireProtectionSystem'],
    [/^Demolition$/, 'Demolition'],
    [/^House Moving$/, 'StructureMove'],
    [/^Manufactured Home Setup$/, 'MobileHomeRV'],
    [/^(Res Building Residential|Comm Building) Addition$/, 'BuildingAddition'],
    [/^(Res (Single Family Residence|Duplex|Building Residential Remodel|3 and 4 Family)|Residential (ADU|Attached Townhome|Accessory Bldg .+))$/, 'ResidentialConstruction'],
    [/^(Comm (Building .+|Multi Family .+)|Commercial Accessory Bldg .+)$/, 'CommercialConstruction'],
    [/^(Residential (Window|Siding)|Siding Repair\/Replace)$/, 'ExteriorOpeningsAndFinishes'],
    [/^(Flatwork|Site\/Civil|Foundation\/Excavation\/Site-work|Paving|Retaining Wall)$/, 'SiteDevelopment'],
    [/^(Sewer|Water|Irrigation Water) Tap$/, 'UtilitiesConnection'],
    [/^Approach\/Curb-Cut\/Driveway$/, 'DrivewayPermit'],
    [/^Deck and\/or Patio$/, 'GeneralBuilding'],
  ]
  const type = types.find(([pattern]) => pattern.test(kind))?.[1]
  if (!type) throw Error('Unsupported Temple improvement type ' + kind)
  const scope = (a.Description || '').trim()
  const replacement = /\breplac(?:e|ing|ement)\b/i.test(scope) ||
    (type === 'Roofing' && /\bremove (?:old |existing )?shingles\b.*\binstall\b/i.test(scope))
  const action = / Addition$/.test(kind) ? 'Addition' : kind === 'Demolition' ? 'Remove' :
    / (Remodel|Finish Out|Upgrade)$/.test(kind) ? 'Alteration' : / New$/.test(kind) ? 'New' :
    replacement && !/\b(?:repair|or|possible|may|not)\b/i.test(scope) ? 'Replacement' :
    type === 'Solar' && /^install(?:ing)? (?:\d+ )?(?:rooftop )?solar panels\b/i.test(scope) ? 'Addition' : null
  // Last_Update is not an issue, final inspection or completion date.
  return { permit_number: a.Permit, application_received_date: day(a.Application_Date),
    improvement_type: type, improvement_status: states[a.Status], improvement_action: action,
    completion_date: null, contractor_type: null }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'permit') throw invalidSourceRecord;
  const request = captures[0].request
  const data = JSON.parse(await readCapture('permit'))
  const id = data.features?.[0]?.attributes?.Permit
  const { record, address } = checked(data, id)
  const q = request.multiValueQueryString
  const expected = { where: "Permit = '" + id + "'", outFields: '*', returnGeometry: 'false', f: 'json' }
  if (request.method !== 'GET' || request.url !== endpoint(record.Fiscal_Year) || Object.keys(q).length !== 4 ||
      Object.entries(expected).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v))
    throw invalidSourceRecord;
  const site = situs(address)
  const item = improvement(record)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  await emit('property_improvement', item)
  await emit('normalized_address', site)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('file', { name: 'City of Temple permit ' + id, document_type: 'BuildingPermit',
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A').replaceAll("'", '%27') })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  // Contractor can contain a business and a contact on separate lines. Applicant alone is not contractor evidence.
  const company = (record.Contractor || '').split(/\\n|\r?\n/)[0].trim()
  if (/\b(?:LLC|INC|LTD|CORP|LLP|LP|BUILDERS|CONSTRUCTION|ROOFING|ELECTRIC|PLUMBING|IRRIGATION)\.?$/i.test(company) &&
      !/[;/]| DBA | OF /i.test(company)) {
    await emit('company', { name: company, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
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
