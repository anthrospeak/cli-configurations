const base = 'https://gis.elpasotexas.gov/arcgis/rest/services/Planning/'
const layers = {
  BRNN: { url: base + 'NewResidential/FeatureServer/1/query', field: 'Issued_Dat', use: 'Residential' },
  BCNN: { url: base + 'NewCommercial/FeatureServer/0/query', field: 'ISSUEDATE', use: 'Commercial' },
}
const day = ms => new Date(ms).toISOString().slice(0, 10)
const validDate = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && day(Date.parse(v)) === v
const text = v => String(v ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
function layerFor(id) {
  if (typeof id !== 'string' || !/^(BRNN|BCNN)\d{2}-\d{5}$/.test(id)) throw invalidSourceRecord;
  return layers[id.slice(0, 4)]
}
const query = (where, fields) => ({ where: [where], outFields: [fields], returnGeometry: ['false'], f: ['json'] })
const byPermit = id => query("B1_ALT_ID = '" + id + "'", '*')
function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map(f => f.attributes)
}
function listed(a) {
  const layer = layerFor(a.B1_ALT_ID)
  const ms = a[layer.field]
  if (!Number.isSafeInteger(ms) || ms <= 0 || ms > Date.now() || ms % 86400000 !== 0)
    throw invalidSourceRecord;
  return { permit_number: a.B1_ALT_ID, issue_date: day(ms) }
}
const direction = /^(?:[NS][EW]?|[EW])$/
const placeholder = /\b(?:UNKNOWN|N A|NA|NONE GIVEN|UNDEFINED|NOT FOUND|UNK|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDETERMINED|UNDEVELOPED|UNDISCLOSED|UNADDRESSED|INVALID|NONE|NULL|TBD|TBA|VACANT|PENDING|REDACTED|CONFIDENTIAL|NO (?:NAME|SITUS|STREET|ADDRESS|LOCATION|NUMBER)|ADDRESS NOT FOUND|NOT KNOWN|NOT PROVIDED|VARIOUS|UNLISTED|NOT (?:ASSIGNED|AVAILABLE|APPLICABLE))\b|^X+(?: |$)/
const suffixes = {
  STREET: 'St', ROAD: 'Rd', LANE: 'Ln', DRIVE: 'Dr', AVENUE: 'Ave', BOULEVARD: 'Blvd',
  TERRACE: 'Ter', TRAIL: 'Trl', PARKWAY: 'Pkwy', COURT: 'Ct', CIRCLE: 'Cir', PLACE: 'Pl',
  COVE: 'Cv', CROSSING: 'Xing', HIGHWAY: 'Hwy', FREEWAY: 'Fwy',
}
function streetParts(number, pre, raw) {
  const unit = / (?:# *|(?:APT|UNIT|STE|SUITE) #? *)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(raw)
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
      placeholder.test(street) || /^(?:STREET|ROAD|ADDRESS|ST|RD|XX+|TBD)$/.test(street) ||
      / \d+$/.test(street) && !/^(?:FM|SH|HWY|CR|COUNTY ROAD|STATE HIGHWAY) /.test(street) || (unit && (placeholder.test(unit[1]) || /^0+$/.test(unit[1]))))
    throw invalidSourceRecord;
  return { street_number: number, street_pre_directional_text: pre || null, street_name: street,
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: unit?.[1] || null,
    route_number: /^(?:FM|SH|HWY|CR|COUNTY ROAD|STATE HIGHWAY) ?(\d+[A-Z]?)$/.exec(street)?.[1] || null }
}

function detail(data, id, issue) {
  const rows = records(data)
  const a = rows[0]
  if (rows.length !== 1 || a?.B1_ALT_ID !== id || listed(a).issue_date !== issue)
    throw invalidSourceRecord;
  const residential = layerFor(id) === layers.BRNN
  const type = text(a.Record_Typ)
  if (residential ? !['NEW CONSTRUCTION', 'NEW RESIDENTIAL'].includes(type)
    : (type && !/^COMMERCIAL\/NEW\//.test(type)) || !/^NEW\b/.test(text(a.Match_addr)))
    throw Error('Conflicting permit category')
  const raw = text(residential ? a.Street_Add : a.Address)
  const match = /^([1-9]\d*[A-Z]?) (.+)$/.exec(raw)
  if (!match || (!residential && ((text(a.SITEADDR_S) && text(a.SITEADDR_S) !== raw) ||
      (a.StreetNum && String(a.StreetNum) !== match[1]) ||
      (text(a.StreetName) && text(a.StreetName) !== match[2]))))
    throw Error('Missing or conflicting site address')
  const street = streetParts(match[1], '', match[2])
  const unit = text(a.Unit_Suite).replace(/^(?:(?:UNIT|APT|SUITE|STE) +)?#? */, '')
  if (text(a.Unit_Suite) && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) ||
      placeholder.test(unit) || /^0+$/.test(unit) || (street.unit_identifier && street.unit_identifier !== unit)))
    throw invalidSourceRecord;
  // The fields named B1_SITUS_Z and StreetZIP contain years on historical records.
  const zip = text(residential ? a.B1_SITUS_Z : a.StreetZIP)
  const postal = /^(79[89]\d{2})(?:-?(\d{4}))?$/.exec(zip)
  if (zip && !/^(?:19|20)\d\d$/.test(zip) && !postal) throw Error('Invalid permit ZIP')
  const address = { ...street, unit_identifier: unit || street.unit_identifier, country_code: 'US',
    state_code: 'TX', county_name: 'El Paso', city_name: null,
    postal_code: postal?.[1] || null, plus_four_postal_code: postal?.[2] || null }
  return { a, address }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (!input.capture_documents?.permit || captures.length !== 1 || captures[0].name !== 'permit')
    throw invalidSourceRecord;
  const request = captures[0].request
  const data = JSON.parse(await readCapture('permit'))
  const row = listed(records(data)[0] || {})
  const id = row.permit_number
  const layer = layerFor(id)
  const { a, address } = detail(data, id, row.issue_date)
  const query = request.multiValueQueryString
  const expected = byPermit(id)
  if (request.method !== 'GET' || request.url !== layer.url ||
      Object.keys(query).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([k, v]) => !Array.isArray(query[k]) || query[k].length !== 1 || query[k][0] !== v[0]))
    throw Error('Inconsistent permit request')
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  const filed = a.B1_FILE_DD
  if (filed != null && (!Number.isSafeInteger(filed) || filed <= 0 || filed > a[layer.field]))
    throw Error('Invalid or conflicting permit filing date')
  // Administrative closure supplies neither a completion nor a final inspection date.
  const status = { ISSUED: 'Permitted', 'ON HOLD': 'OnHold', CANCELLED: 'Cancelled',
    CANCELED: 'Cancelled', COMPLETED: 'Completed', 'IN PROGRESS': 'InProgress' }[text(a.B1_APPL_ST)]
  await emit('property_improvement', {
    permit_number: id, improvement_type: layer.use + 'Construction', improvement_action: 'New',
    application_received_date: filed == null ? null : day(filed), permit_issue_date: row.issue_date,
    improvement_status: status || null, contractor_type: null, completion_date: null,
  })
  await emit('normalized_address', address)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await emit('file', { name: 'City of El Paso construction permit ' + id, document_type: 'BuildingPermit',
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A').replaceAll("'", '%27') })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  const pid = text(a.PID)
  if (/^(?:[A-Z][A-Z0-9]{14}|[1-9]\d{4,9})$/.test(pid) && !placeholder.test(pid)) {
    await emit('parcel', { parcel_identifier: pid })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    const property = { parcel_identifier: pid, property_type: 'LandParcel',
      property_legal_description_text: null, property_usage_type: layer.use }
    const zone = text(a.ZONING)
    if (/^[A-Z][A-Z0-9-]{0,10}$/.test(zone) && !placeholder.test(zone)) property.zoning = zone
    if (/^[1-9]\d*$/.test(text(a.NUMOFUNITS))) property.number_of_units = Number(a.NUMOFUNITS)
    await emit('property', property)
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
