const endpoint = 'https://data.ca.gov/api/3/action/datastore_search'
const resource = 'fe505d9b-8c36-42ba-ba30-08bc4f34e022'
const clean = value => String(value ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const validDate = date => typeof date === 'string' && /^20\d\d-\d\d-\d\d$/.test(date) &&
  Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date
const building = number => typeof number === 'string' && /^BLD\d{2}-\d{5}$/.test(number)

function query(date, key) {
  const filters = { CNTY_NAME: 'Placer', JURIS_NAME: 'PLACER COUNTY', BP_ISSUE_DT1: date }
  if (key) {
    filters._id = Number(key.request_identifier)
    filters.JURS_TRACKING_ID = key.permit_number
  }
  return { resource_id: [resource], filters: [JSON.stringify(filters)], limit: [key ? '2' : '1000'] }
}

function records(data, date) {
  const page = data.result
  if (!validDate(date) || data.success !== true || page?.resource_id !== resource ||
      !Array.isArray(page.records) || page.total !== page.records.length ||
      page.records.some(r => r.CNTY_NAME !== 'Placer' || r.JURIS_NAME !== 'PLACER COUNTY' ||
        r.BP_ISSUE_DT1 !== date || !Number.isSafeInteger(r._id) || r._id <= 0))
    throw invalidSourceRecord;
  return page.records
}

const invalid = /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|NOT PROVIDED|NOT AVAILABLE|NOT APPLICABLE|UNSPECIFIED|NO SITUS|UNK|TBD|TBA|NA|N A|NONE|NULL|NO ADDRESS|NO STREET|NO CITY|UNDETERMINED|MULTIPLE|VARIOUS|VACANT|PLACEHOLDER|TEST|REDACTED|INVALID|PO BOX|P O BOX|XXX+)\b/
function street(line) {
  const m = /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NW|NE|SW|SE) )?([A-Z0-9 '-]+?) (DR|DRIVE|RD|ROAD|CT|COURT|WAY|WY|ST|STREET|LN|LANE|PL|PLACE|CIR|CIRCLE|AVE|AVENUE|BLVD|TER|HWY|PKWY|TRL|LOOP|RDG|RIDGE|PATH)(?: (N|E|S|W|NW|NE|SW|SE))?(?: (?:#\s*|(?:UNIT|STE|APT|SUITE|SPACE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!m || invalid.test(line) || !/[A-Z]/.test(m[3]) || /^0+$/.test(m[6]) ||
      /\b(?:UNIT|SUITE|STE|APT|BLDG|SPACE|LOT|AND|OR|N|S|E|W|NW|SW|NE|SE)\b|\b(?:ST|AVE|DR|RD|CT|LN|WAY|WY) \d/.test(m[3]))
    throw invalidSourceRecord;
  const types = { DRIVE:'Dr', ROAD:'Rd', COURT:'Ct', WY:'Way', STREET:'St', LANE:'Ln', PLACE:'Pl', CIRCLE:'Cir', AVENUE:'Ave', RIDGE:'Rdg' }
  return {
    street_number: m[1], street_pre_directional_text: m[2] ?? null, street_name: m[3],
    street_suffix_type: types[m[4]] ?? m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] ?? null, unit_identifier: m[6] ?? null,
  }
}

function site(r) {
  const raw = /^([^,]+)(?:, ([A-Z][A-Z '-]*))?$/.exec(clean(r.STREET_ADDRESS))
  if (!raw || (raw[2] && invalid.test(raw[2]))) throw Error('Missing or invalid permit address')
  const base = street(raw[1])
  const std = /^([^,]+), ([A-Z][A-Z '-]*), CALIFORNIA, (9[0-6]\d{3})(?:-(\d{4}))?$/.exec(clean(r.STD_ADDRESS))
  if (clean(r.STD_ADDRESS) && (!std || invalid.test(std[2]) || (raw[2] && raw[2] !== std[2]) ||
      JSON.stringify(street(std[1])) !== JSON.stringify(base)))
    throw invalidSourceRecord;
  for (const label of [r.PROJECT_NAME, r.NOTES]) {
    for (const m of clean(label).matchAll(/\b(?:UNIT|APT|STE|SUITE|SPACE)\s*#?\s*([A-Z]*\d+[A-Z0-9-]*|[A-Z])\b/g))
      if (m[1] !== base.unit_identifier) throw Error('Conflicting project unit')
  }
  if (r.APN != null && r.APN !== '' && (typeof r.APN !== 'string' ||
      !/^\d{3}-\d{3}-\d{3}-\d{3}$/.test(r.APN) || /^[0-]+$/.test(r.APN)))
    throw invalidSourceRecord;
  return {
    ...base, route_number: null, city_name: raw[2] ?? std?.[2] ?? null,
    county_name: 'Placer', state_code: 'CA', country_code: 'US',
    postal_code: std?.[3] ?? null, plus_four_postal_code: std?.[4] ?? null,
  }
}

// Table A2 counts units, not instruments. Restrict to a single unit with one explicit BLD number.
function identify(r) {
  if (!building(r.JURS_TRACKING_ID) || r.NO_BUILDING_PERMITS !== 1 ||
      !['SFD', 'SFA', 'ADU', '2 to 4', '5+', 'MH'].includes(r.UNIT_CAT) ||
      !validDate(r.BP_ISSUE_DT1) || r.YEAR !== Number(r.BP_ISSUE_DT1.slice(0, 4))) return null
  if (r.CO_ISSUE_DT1 != null && (!validDate(r.CO_ISSUE_DT1) || r.CO_ISSUE_DT1 < r.BP_ISSUE_DT1 ||
      r.NO_OTHER_FORMS_OF_READINESS !== 1))
    throw Error('Invalid readiness date')
  return { request_identifier: String(r._id), permit_number: r.JURS_TRACKING_ID, issued: r.BP_ISSUE_DT1 }
}

function single(data, key) {
  const rows = records(data, key.issued)
  if (rows.length !== 1) throw invalidSourceRecord;
  const r = rows[0], actual = identify(r)
  if (!actual || Object.keys(actual).some(k => key[k] !== actual[k])) throw Error('Permit identity mismatch')
  return { r, address: site(r) }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures[0]?.request, q = req?.multiValueQueryString
  if (captures.length !== 1 || captures[0].name !== 'permit' || req?.url !== endpoint ||
      req.method !== 'GET' || !q || Object.keys(q).sort().join() !== 'filters,limit,resource_id')
    throw invalidSourceRecord;
  const filters = JSON.parse(q.filters[0])
  const key = { request_identifier: String(filters._id), issued: filters.BP_ISSUE_DT1, permit_number: filters.JURS_TRACKING_ID }
  const expected = query(key.issued, key)
  if (input.captures.request_identifier !== key.request_identifier ||
      Object.keys(expected).some(k => JSON.stringify(q[k]) !== JSON.stringify(expected[k])))
    throw invalidSourceRecord;
  const { r, address } = single(JSON.parse(await readCapture('permit')), key)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(name, value) {
    await writeJson(name, value)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.permit)
  await emit('normalized_address', address)
  // HCD records a certificate of occupancy OR another readiness event. It does not date construction completion.
  const ready = r.CO_ISSUE_DT1 != null && r.NO_OTHER_FORMS_OF_READINESS === 1
  const project = clean(r.PROJECT_NAME)
  const action = /\bNEW (?:SFD|SINGLE FAMILY RESIDENCE|DETACHED ADU|ADU)\b/.test(project) ? 'New'
    : /\bADDITION\b/.test(project) ? 'Addition' : null
  await emit('property_improvement', {
    permit_number: r.JURS_TRACKING_ID, permit_issue_date: r.BP_ISSUE_DT1,
    improvement_status: ready ? 'Completed' : 'Permitted',
    improvement_action: action, improvement_type: action === 'Addition' ? 'BuildingAddition' : 'ResidentialConstruction',
    contractor_type: null, completion_date: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (r.APN) {
    await emit('parcel', { parcel_identifier: r.APN })
    await emit('property', {
      parcel_identifier: r.APN, property_type: 'LandParcel', property_legal_description_text: null,
      property_usage_type: 'Residential', ...(r.UNIT_CAT === 'SFD' && { structure_form: 'SingleFamilyDetached' }),
    })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    await link('property_has_property_improvement', 'property', 'property_improvement')
  }
  await emit('file', {
    name: 'Placer County building permit ' + r.JURS_TRACKING_ID + ' in California HCD APR Table A2',
    document_type: 'BuildingPermit',
    original_url: endpoint + '?' + Object.keys(expected).map(k => k + '=' + encodeURIComponent(expected[k][0])).join('&'),
  })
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
