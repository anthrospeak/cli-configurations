const endpoint = 'https://services5.arcgis.com/RmXXW3PwBZGOxlSe/arcgis/rest/services/Permit_Data_With_XY/FeatureServer/0/query'
const valid = id => typeof id === 'string' && /^\d{2}-\d{5}$/.test(id)
function date(s) {
  if (typeof s !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(s) ||
      !Number.isFinite(Date.parse(s)) || new Date(s).toISOString().slice(0, 10) !== s)
    throw invalidSourceRecord;
  return Date.parse(s)
}

const text = v => (v ?? '').replace(/\s+/g, ' ').trim()
const upper = v => text(v).toUpperCase()
const missing = /\b(?:MISSING|T B D|TBA|TEST|MULTIPLE|VARIOUS|NONAME|UNADDRESSED|UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNNAMED|UNAVAILABLE|UNDISCLOSED|UNDETERMINED|INVALID|VACANT|PENDING|TBD|REDACTED|CONFIDENTIAL|N A|NA|NO (?:STREET|SITUS|ADDRESS|NAME)|NOT (?:ASSIGNED|APPLICABLE|AVAILABLE))\b|^X+$/
function street(line) {
  const match = /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#\s*|(?:APT|UNIT|SUITE|STE)[ -]#?\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!match) throw Error('Expected a numbered street')
  const [, number, raw, unit] = match
  const parts = raw.split(' ')
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && dir.test(parts.at(-1)) ? parts.pop() : null
  const type = /^(?:ST|LN|RD|AVE|DR|CT|BLVD|HWY|EXPY|FWY|PKWY|PL|TER|CIR|TRL|CV|TRCE|WAY|LOOP|PASS|BND|PT|SQ|XING|WALK|RUN|PATH|VW|CRK)$/
  const suffix = parts.length > 1 && type.test(parts.at(-1)) ? parts.pop() : null
  const name = parts.join(' ')
  if (/^9{5,}/.test(number) || !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:APT|SUITE|UNIT|STE|BLDG|BUILDING|LOT|TRLR|P\.?O\.? BOX)\b/.test(name) ||
      /\b(?:N|S|W|E|NE|NW|SE|SW)\b/.test(name) || missing.test(name) || missing.test(unit || '') || /^0+$/.test(unit) ||
      /\b(?:ST|DR|LN|RD|BLVD|CT|EXPY|FWY) \d/.test(name))
    throw invalidSourceRecord;
  const route = /^(?:FM|CR|SH|HWY|COUNTY ROAD|STATE HIGHWAY) ?(\d+[A-Z]?)$/.exec(name)
  return { street_number: number, street_name: name, street_pre_directional_text: pre,
    street_post_directional_text: post, street_suffix_type: suffix ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: unit || null, route_number: route?.[1] || null }
}


function category(raw, subtype) {
  if (/^ROOF/.test(raw)) return 'Roofing'
  if (/^PLUMBING/.test(raw)) return 'Plumbing'
  if (/^ELECTRIC|^TPOLE$/.test(raw)) return 'Electrical'
  if (/MECHANICAL|HVAC/.test(raw)) return 'MechanicalHVAC'
  if (/WINDOW|DOOR REPLACEMENT/.test(raw)) return 'ExteriorOpeningsAndFinishes'
  if (/^DEMOLITION/.test(raw)) return 'Demolition'
  if (/^SWIMMING POOL/.test(raw)) return 'PoolSpaInstallation'
  if (/ADDITION/.test(raw)) return 'BuildingAddition'
  if (/RESIDENTIAL|COMMERCIAL|REMODEL|RENOVATION/.test(raw)) {
    if (/COMMERCIAL/.test(raw + ' ' + subtype)) return 'CommercialConstruction'
    if (/RESIDENTIAL|SINGLE-FAMILY/.test(raw + ' ' + subtype)) return 'ResidentialConstruction'
    return 'GeneralBuilding'
  }
  throw Error('Unsupported Tyler work type')
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const meta = input.captures
  if (meta.captures.length !== 1 || meta.captures[0].name !== 'permit' || !input.capture_documents?.permit)
    throw invalidSourceRecord;
  const req = meta.captures[0].request
  const data = JSON.parse(await readCapture('permit'))
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) || data.features.length !== 1)
    throw invalidSourceRecord;
  const r = data.features[0].attributes
  const id = r.PERMIT_NO, day = new Date(r.ISSUED).toISOString().slice(0,10)
  const where = "PERMIT_NO='" + id + "' AND ISSUED=DATE '" + day + "'"
  const expected = { where, outFields: '*', orderByFields: 'PERMIT_NO ASC', returnGeometry: 'false', f: 'json' }
  const q = req.multiValueQueryString
  if (!valid(id) || meta.request_identifier !== id || date(day) !== r.ISSUED ||
      req.method !== 'GET' || req.url !== endpoint || Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v))
    throw invalidSourceRecord;
  const site = { ...street(upper(r.SITE_ADDR)), country_code: 'US', state_code: 'TX', county_name: 'Smith',
    city_name: null, postal_code: null, plus_four_postal_code: null }
  const raw = upper(r.PermitType), subtype = upper(r.PermitSubType)
  const action = raw + ' ' + subtype
  const type = category(raw, subtype)
  const details = { permit_number: id, permit_issue_date: day, improvement_type: type,
    improvement_status: ({ ISSUED: 'Permitted', COMPLETED: 'Completed', CANCELLED: 'Cancelled',
      'ON HOLD': 'OnHold', 'IN PROGRESS': 'InProgress' })[upper(r.STATUS)] || null,
    improvement_action: /REPLACEMENT/.test(action) ? 'Replacement' : /REPAIR/.test(action) ? 'Repair' :
      /ALTERATION|REMODEL|RENOVATION/.test(action) ? 'Alteration' : /DEMOLITION/.test(action) ? 'Remove' :
      /ADDITION/.test(action) ? 'Addition' : /\bNEW\b/.test(action) ? 'New' : null,
    contractor_type: null, completion_date: null }
  if (r.FEES_CHARGED != null) {
    if (!Number.isFinite(r.FEES_CHARGED) || r.FEES_CHARGED < 0) throw Error('Invalid fees')
    details.fee = r.FEES_CHARGED
  }
  const pid = text(r.SITE_APN)
  if (pid && !/^PID-[1-9]\d*$/.test(pid)) throw Error('Invalid site APN')
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  await emit('property_improvement', details)
  await emit('normalized_address', site)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (pid) {
    await emit('parcel', { parcel_identifier: pid })
    await emit('property', { parcel_identifier: pid, property_type: 'LandParcel', property_legal_description_text: null })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    await link('property_has_property_improvement', 'property', 'property_improvement')
  }
  const contractor = text(r.CONTRACTOR_NAME)
  if (/\b(?:LLC|INC|COMPANY|CORP|LTD|PLUMBING|CONSTRUCTION|ROOFING|ELECTRIC|BUILDERS)\.?$/i.test(contractor)) {
    await emit('company', { name: contractor, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
  }
  await emit('file', { name: 'City of Tyler permit ' + id, original_url: meta.sourceUrl.replaceAll('*','%2A') })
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
