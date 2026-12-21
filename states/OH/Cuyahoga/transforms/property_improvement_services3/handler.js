const layer = 'https://services3.arcgis.com/dty2kHktVXHrqO8i/arcgis/rest/services/Building_Permits/FeatureServer/0/query'
const validPermit = value => typeof value === 'string' && /^[A-Z0-9][A-Z0-9-]{1,40}$/.test(value)
function date(stamp) {
  if (!Number.isSafeInteger(stamp) || stamp <= 0) throw Error('Invalid permit timestamp')
  return new Date(stamp).toISOString().slice(0,10)
}
function identifier(a) {
  if (!Number.isSafeInteger(a?.OBJECTID) || a.OBJECTID < 1 || !validPermit(a.PERMIT_ID))
    throw Error('Missing permit identity')
  return {request_identifier: String(a.OBJECTID), permit_number: a.PERMIT_ID, issued: date(a.ISSUE_DATE)}
}
function predicate(key) {
  return "OBJECTID=" + key.request_identifier + " AND PERMIT_ID='" + key.permit_number + "'" +
    " AND ISSUE_DATE >= DATE '" + key.issued + "' AND ISSUE_DATE < DATE '" +
    date(Date.parse(key.issued) + 86400000) + "'"
}
function detail(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  const key = identifier(a)
  const match = /^(.+?), *(CLEVELAND), *OH(?:,? *(\d{5}(?:-\d{4})?))?$/.exec(clean(a.PRIMARY_ADDRESS))
  if (!match) throw Error('Missing or ambiguous Cleveland site')
  const address = site(match[1], match[2], match[3])
  const parcel = a.PARCEL_NUMBER
  if (typeof parcel !== 'string' || !/^\d{8}[A-Z0-9]?$/.test(parcel) || /^0+$/.test(parcel) ||
      (clean(a.DW_Parcel) && a.DW_Parcel !== parcel))
    throw invalidSourceRecord;
  const filed = a.FILE_DATE == null ? null : date(a.FILE_DATE)
  if (filed && filed > key.issued) throw Error('Conflicting permit dates')
  if (a.TOTAL_FEES_PAID != null && (!Number.isFinite(a.TOTAL_FEES_PAID) || a.TOTAL_FEES_PAID < 0))
    throw Error('Invalid permit fee')
  return {a, key, address, parcel, filed}
}

const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const placeholder = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX)\b/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts'.split(' ')

function site(line, city, zip) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!m || /^0+[A-Z]?$/.test(m[3]) || placeholder.test(line) || !/^[A-Z][A-Z '-]*$/.test(city) || placeholder.test(city) ||
      (zip && !/^4\d{4}(?:-\d{4})?$/.test(zip)))
    throw Error('Missing or invalid property address')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unknown suffix or unmarked unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z1-9]/.test(s) ||
      /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s)))
    throw invalidSourceRecord;
  return {
    street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: null, city_name: city,
    postal_code: zip?.slice(0,5) || null, plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Cuyahoga', state_code: 'OH', country_code: 'US'
  }
}

function classify(a, usage) {
  const kind = clean(a.PERMIT_CATEGORY)
  if (/\bELECTRICAL\b/.test(kind)) return 'Electrical'
  if (/\b(?:HVAC|MECHANICAL|REFRIGERATION)\b/.test(kind)) return 'MechanicalHVAC'
  if (/\bPLUMBING\b/.test(kind)) return 'Plumbing'
  if (/\bDEMOLITION\b/.test(kind)) return 'Demolition'
  if (/\bROOFING\b/.test(kind)) return 'Roofing'
  if (kind === 'FENCE') return 'Fencing'
  if (usage) return usage + 'Construction'
  if (/BUILDING PERMIT/.test(clean(a.PERMIT_TYPE) + ' ' + clean(a.PERMIT_SUBTYPE))) return 'GeneralBuilding'
  return null
}
function action(a) {
  const task = clean(a.JOB_DESCRIPTION)
  if (/\b(?:ALTERATIONS?|REMODEL)\b/.test(task)) return 'Alteration'
  if (/^ADDITION$/.test(task)) return 'Addition'
  if (/^REPAIRS?$/.test(task)) return 'Repair'
  if (/^REPLACEMENT$/.test(task)) return 'Replacement'
  if (/^(?:NEW CONSTRUCTION|NEW BUILDING)$/.test(task) ||
      (a.PERMIT_CATEGORY === 'New' && /^ERECT\b/.test(clean(a.WORK_DESCRIPTION)))) return 'New'
  if (/^(?:DEMOLITION|REMOVAL)$/.test(task)) return 'Remove'
  return null
}
async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const {a, key, address, parcel, filed} = detail(JSON.parse(await readCapture('source')))
  const request = input.captures.captures.find(c => c.name === 'source')?.request
  const query = request?.multiValueQueryString
  if (request?.url !== layer || request.method !== 'GET' || query?.where?.length !== 1 ||
      query.where[0] !== predicate(key) || query.outFields?.[0] !== '*' ||
      input.captures.request_identifier !== key.request_identifier)
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_' + to})
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.source)
  await emit('normalized_address', address)
  await emit('parcel', {parcel_identifier: parcel})
  const group = clean(a.PERMIT_SUBTYPE) + ' ' + clean(a.PERMIT_CATEGORY)
  const usage = /\bRESIDENTIAL\b/.test(group) ? 'Residential' : /\bCOMMERCIAL\b/.test(group) ? 'Commercial' : undefined
  await emit('property', {parcel_identifier: parcel, property_type: 'LandParcel',
    property_legal_description_text: null, property_usage_type: usage})
  const status = clean(a.CURRENT_TASK_STATUS)
  const license = clean(a.CONTRATOR_LICENSE_ID)
  const homeowner = /\bHOMEOWNER PERMIT\b/.test(clean(a.WORK_DESCRIPTION))
  const companies = clean(a.CONTRATOR_BUSINESS_NAME).split(/\s*;\s*/).filter(s =>
    s && !placeholder.test(s) && !/\b(?:OWNER|HOMEOWNER|SELF)\b/.test(s))
  if (homeowner && companies.length) throw Error('Conflicting contractor information')
  await emit('property_improvement', {
    permit_number: key.permit_number, permit_issue_date: key.issued,
    application_received_date: filed, completion_date: null,
    fee: a.TOTAL_FEES_PAID ?? undefined,
    improvement_type: classify(a, usage), improvement_action: action(a),
    improvement_status: /CANCELLED|CANCELED|VOID/.test(status) ? 'Cancelled' :
      status === 'PERMIT CLOSED' || status === 'FINAL APPROVED' ? 'Completed' :
      /ON HOLD/.test(status) ? 'OnHold' : /EXPIRED|DENIED|REVOKED/.test(status) ? null : 'Permitted',
    contractor_type: homeowner ? null : /^GEN\d/.test(license) ? 'GeneralContractor' :
      /^(?:HVAC|PLUM|ELEC)\d/.test(license) ? 'Specialist' : null,
    is_owner_builder: homeowner ? true : undefined
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_has_property_improvement', 'property', 'property_improvement')
  await emit('file', {name: 'Cleveland issued permit ' + key.permit_number, document_type: 'BuildingPermit',
    original_url: input.captures.sourceUrl.replaceAll('*', '%2A')})
  await link('property_improvement_has_file', 'property_improvement', 'file')
  for (const [i,name] of [...new Set(companies)].entries()) {
    const ref = 'company_' + i
    await emit('company', {name, sunbiz_document_number: null}, ref)
    await link('property_improvement_has_contractor', 'property_improvement', ref)
    // A single license or contact cannot be assigned across multiple businesses.
    if (companies.length !== 1) continue
    if (/^[A-Z0-9-]+$/.test(license) && !placeholder.test(license) && !/^0+$/.test(license)) {
      await emit('license', {license_identifier: license})
      await link('contractor_has_license', ref, 'license')
    }
    const person = /^([A-Z]{2,})(?: ([A-Z])\.?)? ([A-Z]{2,})$/.exec(clean(a.CONTRACTOR_NAME))
    if (person && !placeholder.test(person[0]) && !/\b(?:INC|LLC|CORP|OWNER|CO)\b/.test(person[0])) {
      const title = v => v[0] + v.slice(1).toLowerCase()
      await emit('person', {first_name: title(person[1]), middle_name: person[2] || null,
        last_name: title(person[3]), birth_date: null, prefix_name: null, suffix_name: null,
        us_citizenship_status: null, veteran_status: null})
      await link('contractor_has_person', ref, 'person')
    }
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
