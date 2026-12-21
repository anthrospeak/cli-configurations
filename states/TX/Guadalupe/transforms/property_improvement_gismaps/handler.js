const endpoint = 'https://gismaps.newbraunfels.gov/arcserverwa22/rest/services/MapServices/PermitSearch/MapServer/0/query'
const scope = "Permit_County = 'Guadalupe' AND Permit_Group = 'Building'"
const validNumber = id => typeof id === 'string' && /^[A-Z]+\d{2,4}-[A-Z0-9-]+$/.test(id)
const day = ms => new Date(ms).toISOString().slice(0, 10)
const text = s => (s ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const query = (where, fields) => ({
  where: [scope + ' AND ' + where], outFields: [fields], returnGeometry: ['false'], f: ['json'],
})
const byNumber = id => query("CoNB_Permit_Number = '" + id + "'", '*')

function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map(({ attributes: a }) => {
    if (text(a.Permit_County) !== 'GUADALUPE' || text(a.Permit_Group) !== 'BUILDING' ||
        !validNumber(a.CoNB_Permit_Number) || typeof a.uniquePMT_ID !== 'string' || !/^[1-9]\d*$/.test(a.uniquePMT_ID) ||
        !Number.isSafeInteger(a.Permit_Issue_Date) || a.Permit_Issue_Date <= 0)
      throw Error('Unexpected county, group, permit identifier or issue date')
    return a
  })
}

// The map repeats permit attributes for each contractor, registration or applicant.
function checkPermit(rows, id) {
  const fields = ['Subd', 'DATASOURCE', 'uniquePMT_ID', 'Permit_Address', 'Permit_Issue_Date', 'Permit_Submit_Date',
    'Permit_Status', 'Permit_Status_Date', 'Permit_Type_Name', 'Permit_TYPE_DESC',
    'Permit_SUBTYPE_DESC', 'Permit_SubCategory_DESC', 'Permit_Classification', 'Permit_Label', 'GISAddrKey']
  if (!rows.length || rows.some(a => a.CoNB_Permit_Number !== id || fields.some(k => a[k] !== rows[0][k])))
    throw invalidSourceRecord;
  return rows[0]
}
const direction = /^(?:[NS][EW]?|[EW])$/
const placeholder = /\b(?:UNDEFINED|RESTRICTED|UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDETERMINED|UNDEVELOPED|UNDISCLOSED|UNADDRESSED|INVALID|NONE|NULL|TBD|TBA|VACANT|PENDING|REDACTED|CONFIDENTIAL|NO (?:NAME|SITUS|STREET|ADDRESS|LOCATION|NUMBER)|ADDRESS NOT FOUND|NOT KNOWN|NOT PROVIDED|VARIOUS|UNLISTED|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE))\b|^X+(?: |$)|^N\s*\/?\s*A$/
const suffixes = {
  STREET: 'St', ROAD: 'Rd', LANE: 'Ln', DRIVE: 'Dr', AVENUE: 'Ave', BOULEVARD: 'Blvd',
  TERRACE: 'Ter', TRAIL: 'Trl', PARKWAY: 'Pkwy', COURT: 'Ct', CIRCLE: 'Cir', PLACE: 'Pl',
  COVE: 'Cv', CROSSING: 'Xing', HIGHWAY: 'Hwy', FREEWAY: 'Fwy',
}
function streetParts(number, pre, raw) {
  const unit = / (?:# *|(?:APT|UNIT|STE|SUITE) +#? *)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
  const words = (unit ? raw.slice(0, unit.index) : raw).split(' ')
  if (!pre && direction.test(words[0])) pre = words.shift()
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const last = words.at(-1)
  let suffix = null
  if (words.length > 1) {
    suffix = suffixes[last] || (/^(?:RD|DR|LN|AVE|ST|BLVD|CT|TER|HWY|FWY|TRL|CIR|CV|PKWY|WAY|PL|LOOP|XING|RUN|TRCE|BND|WALK|PATH|PASS|SQ|VW|PT|GLN|CRK)$/.test(last)
      ? last[0] + last.slice(1).toLowerCase() : null)
    if (suffix) words.pop()
  }
  const street = words.join(' ')
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || (pre && !direction.test(pre)) ||
      !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(street) || !/[A-Z]/.test(street) || /^(?:[0-9]+|N[ .-]?A|T\.?B\.?D\.?)$/.test(street) ||
      /\b(?:[NS][EW]?|[EW]|UNIT|APT|APARTMENT|SUITE|STE|BLDG|BUILDING|LOT|P\.?O\.? BOX)\b/.test(street) ||
      /^(?:GENERAL DELIVERY|P\.? ?O\.? ?BOX|PRIVATE ROAD UNKNOWN)\b|\b(?:ST|AVE|RD|DR|BLVD|LN|CT|PL|PKWY) \d+[A-Z]?$/.test(street) ||
      placeholder.test(street) || (unit && (placeholder.test(unit[1]) || /^0+$/.test(unit[1]))))
    throw invalidSourceRecord;
  return { street_number: number, street_pre_directional_text: pre || null, street_name: street,
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: unit?.[1] || null,
    route_number: null }
}

function address(a) {
  // Only Permit_Address supplies situs. Contractor_Address is unrelated.
  const raw = text(a.Permit_Address).replace(/ \(((?:SUITE|STE|UNIT|APT) [A-Z0-9-]+)\)$/, ' $1')
  const match = /^([1-9]\d*[A-Z]?) (.+?)(?:, (\d{5})(?:-(\d{4}))?)?$/.exec(raw)
  if (!match || /^(?:00000|99999)$/.test(match[3])) throw Error('Missing or invalid permit address')
  return { ...streetParts(match[1], '', match[2]), country_code: 'US', state_code: 'TX', county_name: 'Guadalupe',
    city_name: null, postal_code: match[3] || null, plus_four_postal_code: match[4] || null }
}

function date(ms) {
  if (ms == null) return null
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > Date.now()) throw invalidSourceRecord;
  return day(ms)
}

function contractorType(row) {
  const role = text(row.Contractor_Type)
  if (/^GENERAL CONTRACTOR\b/.test(role)) return 'GeneralContractor'
  if (/ELECTRIC|PLUMB|MECHANICAL|IRRIGAT|HVAC|ROOF|SOLAR/.test(role)) return 'Specialist'
  return null
}

function improvement(a, rows) {
  const kind = text(a.Permit_Type_Name)
  const work = text(a.Permit_SUBTYPE_DESC)
  const label = text(a.Permit_Label)
  const type = {
    ELECTRICAL: 'Electrical', PLUMBING: 'Plumbing', MECHANICAL: 'MechanicalHVAC',
    IRRIGATION: 'LandscapeIrrigation', 'SOLAR INSTALLATION': 'Solar', FENCE: 'Fencing',
    ADDITION: 'BuildingAddition', ROOFING: 'Roofing', 'POOL-SPA': 'PoolSpaInstallation',
    DEMOLITION: 'Demolition', 'INTERIOR ONLY DEMO': 'Demolition',
  }[work] || (kind === 'FLOODPLAIN DEVELOPMENT PERMIT' ? 'SiteDevelopment'
    : kind.startsWith('RESIDENTIAL - ') ? 'ResidentialConstruction'
    : kind.startsWith('COMMERCIAL - ') ? 'CommercialConstruction' : null)
  if (!type) throw Error('Unsupported building permit type')
  const action = { 'NEW BUILD': 'New', ADDITION: 'Addition', 'ALTERATION-REMODEL': 'Alteration',
    DEMOLITION: 'Remove', 'INTERIOR ONLY DEMO': 'Remove' }[work]
    || (/^(?:FOUNDATION )?REPAIR$/.test(label) ? 'Repair' : /^REPLACE(?:MENT)?\b/.test(label) ? 'Replacement' : null)
  const status = text(a.Permit_Status)
  const applied = date(a.Permit_Submit_Date)
  const issued = date(a.Permit_Issue_Date)
  const changed = date(a.Permit_Status_Date)
  if (!issued || (applied && applied > issued) || (changed && changed < issued))
    throw Error('Conflicting permit dates')
  const roles = new Set(rows.map(contractorType))
  return {
    permit_number: a.CoNB_Permit_Number, improvement_type: type, improvement_action: action,
    application_received_date: applied, permit_issue_date: issued,
    improvement_status: { ISSUED: 'Permitted', CANCELLED: 'Cancelled', 'ON HOLD': 'OnHold',
      COMPLETED: 'Completed', 'IN PROGRESS': 'InProgress' }[status] || null,
    // CLOSED establishes administrative closure only.
    permit_close_date: status === 'CLOSED' ? changed : null, completion_date: null,
    contractor_type: roles.size === 1 ? contractorType(a) : null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (!input.capture_documents?.permit || captures.length !== 1 || captures[0].name !== 'permit')
    throw invalidSourceRecord;
  const request = captures[0].request
  const rows = records(JSON.parse(await readCapture('permit')))
  const id = rows[0]?.CoNB_Permit_Number
  const a = checkPermit(rows, id)
  const q = request.multiValueQueryString
  const expected = byNumber(id)
  if (request.method !== 'GET' || request.url !== endpoint || Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0]))
    throw Error('Permit number and capture request disagree')
  const site = address(a)
  const permit = improvement(a, rows)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  await emit('property_improvement', permit)
  await emit('normalized_address', site)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('file', { name: 'New Braunfels permit ' + id, document_type: 'BuildingPermit',
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A').replaceAll("'", '%27') })
  await link('property_improvement_has_file', 'property_improvement', 'file')

  // A city registration number is not a trade license. Link only named contractor businesses.
  const companies = new Set()
  for (const row of rows) {
    const name = text(row.Contractor_Name).replace(/(?: \((?:EL|ME|PL|GC|IR)\))+$/, '')
    const entity = / (?:LLC|INC|LTD|LP|CORP|LLP)\.?(?: DBA .+)?$/
    const trade = / (?:MECHANICAL SERVICES|LANDSCAPE|AIR CONDITIONING|ROOFING|PLUMBING|ELECTRIC)$/
    if (contractorType(row) && /^[A-Z0-9 .,'&-]+$/.test(name) && (entity.test(name) || trade.test(name)) &&
        !placeholder.test(name) && !/\b(?:ET AL|TRUST|HOMEOWNER|EXEMPTION)\b/.test(name))
      companies.add(name)
  }
  let index = 0
  for (const name of [...companies].sort()) {
    const key = 'company_' + (++index)
    await emit('company', { name, sunbiz_document_number: null }, key)
    await link('property_improvement_has_contractor', 'property_improvement', key)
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
