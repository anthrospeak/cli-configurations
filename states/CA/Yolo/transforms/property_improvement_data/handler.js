// California HCD APR Table A2, jurisdiction-reported housing production.
const endpoint = 'https://data.ca.gov/api/3/action/datastore_search'
const resource = 'fe505d9b-8c36-42ba-ba30-08bc4f34e022'
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function day(s) {
  return (
    typeof s === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function query(date, key) {
  const filters = { CNTY_NAME: 'Yolo', BP_ISSUE_DT1: date }
  if (key) {
    filters._id = Number(key.request_identifier)
    filters.JURS_TRACKING_ID = key.tracking_id
  }
  return {
    resource_id: [resource],
    filters: [JSON.stringify(filters)],
    limit: [key ? '2' : '1000'],
  }
}
function read(payload, date) {
  const d = payload.result
  if (
    payload.success !== true ||
    d?.resource_id !== resource ||
    !Array.isArray(d.records) ||
    d.total_was_estimated === true ||
    d.total !== d.records.length ||
    d.records.some(
      (r) =>
        r.CNTY_NAME !== 'Yolo' ||
        r.BP_ISSUE_DT1 !== date ||
        !Number.isSafeInteger(r._id) ||
        r._id <= 0,
    ) ||
    new Set(d.records.map((r) => r._id)).size !== d.records.length
  )
    throw invalidSourceRecord;
  return d.records
}
// Local tracking IDs also include project names, addresses and planning numbers.
// Accept only identifiable building records for one permitted unit in the issue year's APR.
function identify(r) {
  const id = r.JURS_TRACKING_ID
  const format = {
    'YOLO COUNTY': /^BR\d{2}-\d{3}$/,
    WOODLAND: /^BLDG-\d{2}-\d{5}$/,
    DAVIS: /^BP#\d{2}-\d{3,5}$/,
  }
  if (
    typeof id !== 'string' ||
    !Object.hasOwn(format, r.JURIS_NAME) ||
    !format[r.JURIS_NAME].test(id) ||
    r.NO_BUILDING_PERMITS !== 1 ||
    !day(r.BP_ISSUE_DT1) ||
    r.YEAR !== Number(r.BP_ISSUE_DT1.slice(0, 4)) ||
    !['SFD', 'SFA', 'ADU', 'MH', '2 to 4', '5+'].includes(r.UNIT_CAT)
  )
    return null
  if (
    r.CO_ISSUE_DT1 != null &&
    (!day(r.CO_ISSUE_DT1) || r.CO_ISSUE_DT1 < r.BP_ISSUE_DT1 || r.NO_OTHER_FORMS_OF_READINESS !== 1)
  )
    throw Error('Occupancy conflicts with permit date')
  return { request_identifier: String(r._id), issued: r.BP_ISSUE_DT1, tracking_id: id }
}
function currentParcel(r) {
  const apn = r.APN
  if (apn == null || apn === '') return null
  if (typeof apn !== 'string') throw invalidSourceRecord;
  // County reports sometimes omit the initial zero. The assessment suffix is separate.
  let id
  if (r.JURIS_NAME === 'YOLO COUNTY' && /^[1-9]\d{7}$/.test(apn)) id = '0' + apn
  else if (/^\d{3}-\d{3}-\d{3}(?:-000)?$/.test(apn)) id = apn.split('-').slice(0, 3).join('')
  else if (/^\d{9}$/.test(apn)) id = apn
  if (!id || /^0+$|^9+$|^09{8}$/.test(id)) throw invalidSourceRecord;
  return id
}
const placeholder =
  /\b(UNINCORPORATED|YOLO COUNTY|NO ADDRESS|NO NAME|NOT AVAILABLE|NOT ASSIGNED|NOT APPLICABLE|NO SITUS|NO STREET|NO CITY|UNKNOWN|UNK|NONE|NULL|NA|VACANT|UNASSIGNED|UNNAMED|UNAVAILABLE|REDACTED|MULTIPLE|VARIOUS|TBD|TEST|X+)\b/
function street(value) {
  const suffix = {
    AVENUE: 'AVE',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    COURT: 'CT',
    DRIVE: 'DR',
    LANE: 'LN',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    ROAD: 'RD',
    STREET: 'ST',
    TERRACE: 'TER',
    TRAIL: 'TRL',
  }
  let line = text(value).replace(/\./g, '')
  const marker = /(?:,? (?:#\s*|(?:APT|UNIT|STE|SUITE|SPACE) #?)([A-Z0-9]+(?:-[A-Z0-9]+)?))$/.exec(
    line,
  )
  const unit = marker?.[1] || null
  if (marker) line = line.slice(0, marker.index)
  if (placeholder.test(line) || (unit && (placeholder.test(unit) || /^(0+|\d+-\d+)$/.test(unit))))
    throw invalidSourceRecord;
  line = line.replace(
    /\b(AVENUE|BOULEVARD|CIRCLE|COURT|DRIVE|LANE|PLACE|PARKWAY|ROAD|STREET|TERRACE|TRAIL)$/,
    (word) => suffix[word],
  )
  const route = /^([1-9]\d{0,5}) ((?:COUNTY ROAD|CR|HWY) (\d+[A-Z]?))$/.exec(line)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|E|S|W|NE|NW|SW|SE) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|CIR|CT|DR|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PARK)$/.exec(
      line,
    )
  if (
    /^9{5,} /.test(line) ||
    (!route &&
      (!m ||
        !/[A-Z]/.test(m[3]) ||
        /^\d+ |\b(?:N|E|S|W|NE|NW|SW|SE|LOT|UNIT|APT|SUITE|STE|BLDG|SPACE|BOX|AND|AT)\b|\b(?:ST|RD|AVE|DR|LN|PL|CT) \d/.test(
          m[3],
        )))
  )
    throw invalidSourceRecord;
  return {
    street_number: route ? route[1] : m[1],
    street_name: route ? route[2] : m[3],
    street_pre_directional_text: m?.[2] || null,
    street_post_directional_text: null,
    street_suffix_type: route ? null : m[4][0] + m[4].slice(1).toLowerCase(),
    unit_identifier: unit,
    route_number: route?.[3] || null,
  }
}
function site(r) {
  const std = /^(.+), ([A-Z][A-Z '-]*), CALIFORNIA, (95\d{3})(?:-(\d{4}))?$/.exec(
    text(r.STD_ADDRESS),
  )
  if (!std || std[2].length < 2 || placeholder.test(std[2]) || std[4] === '0000')
    throw Error('Missing standardized site')
  const reported = street(r.STREET_ADDRESS)
  if (JSON.stringify(reported) !== JSON.stringify(street(std[1])))
    throw invalidSourceRecord;
  for (const value of [r.PROJECT_NAME, r.NOTES]) {
    for (const match of text(value).matchAll(
      /\b(?:UNIT|APT|STE|SUITE|SPACE)(?:\s*#\s*|\s+)([A-Z0-9-]+)\b/g,
    )) {
      if (match[1] !== reported.unit_identifier) throw Error('Conflicting project unit')
    }
  }
  return {
    ...reported,
    city_name: std[2],
    county_name: 'Yolo',
    state_code: 'CA',
    country_code: 'US',
    postal_code: std[3],
    plus_four_postal_code: std[4] || null,
  }
}
function validKey(key) {
  if (
    !key ||
    Array.isArray(key) ||
    Object.keys(key).sort().join() !== 'issued,request_identifier,tracking_id' ||
    !day(key.issued) ||
    typeof key.request_identifier !== 'string' ||
    !/^([1-9]\d{0,14})$/.test(key.request_identifier) ||
    typeof key.tracking_id !== 'string' ||
    !/^(?:BR\d{2}-\d{3}|BLDG-\d{2}-\d{5}|BP#\d{2}-\d{3,5})$/.test(key.tracking_id)
  )
    throw Error('Expected unmodified Yolo permit list row')
}
function single(data, key) {
  const rows = read(data, key.issued)
  if (rows.length !== 1) throw invalidSourceRecord;
  const r = rows[0],
    actual = identify(r)
  if (!actual || Object.keys(actual).some((k) => actual[k] !== key[k]))
    throw Error('Permit identity mismatch')
  return { r, address: site(r), parcel: currentParcel(r) }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request,
    q = req?.multiValueQueryString
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    req.method !== 'GET' ||
    req.url !== endpoint ||
    Object.keys(q).sort().join() !== 'filters,limit,resource_id'
  )
    throw invalidSourceRecord;
  const filters = JSON.parse(q.filters[0]),
    key = {
      request_identifier: String(filters._id),
      issued: filters.BP_ISSUE_DT1,
      tracking_id: filters.JURS_TRACKING_ID,
    }
  validKey(key)
  const expected = query(key.issued, key)
  if (
    input.captures.request_identifier !== key.request_identifier ||
    Object.keys(expected).some((k) => JSON.stringify(expected[k]) !== JSON.stringify(q[k]))
  )
    throw invalidSourceRecord;
  const { r, address, parcel } = single(JSON.parse(await readCapture('permit')), key)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(name, data) {
    await writeJson(name, data)
    await link(name + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('normalized_address', address)
  // Readiness can mean a certificate of occupancy or another event. Do not assign an inspection date.
  const ready = r.CO_ISSUE_DT1 != null && r.NO_OTHER_FORMS_OF_READINESS === 1
  await emit('property_improvement', {
    permit_number: r.JURS_TRACKING_ID,
    permit_issue_date: r.BP_ISSUE_DT1,
    improvement_type: r.UNIT_CAT === 'MH' ? 'MobileHomeRV' : 'ResidentialConstruction',
    improvement_status: ready ? 'Completed' : 'Permitted',
    completion_date: null,
    contractor_type: null,
  })
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (parcel) {
    await emit('parcel', { parcel_identifier: parcel })
    await emit('property', {
      parcel_identifier: parcel,
      property_type: 'LandParcel',
      property_usage_type: 'Residential',
      ...(r.HISTORIC_SITES === 'No'
        ? { historic_designation: false }
        : /^Yes\s*[-–]\s*(National|State|Local)$/i.test(r.HISTORIC_SITES)
          ? { historic_designation: true }
          : {}),
      property_legal_description_text: null,
      ...(r.UNIT_CAT === 'SFD' ? { structure_form: 'SingleFamilyDetached' } : {}),
      ...(r.UNIT_CAT === 'MH' ? { structure_form: 'MobileHome' } : {}),
    })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    await link('property_has_property_improvement', 'property', 'property_improvement')
  }
  await emit('file', {
    name:
      r.JURIS_NAME + ' building permit ' + r.JURS_TRACKING_ID + ' in California HCD APR Table A2',
    document_type: 'BuildingPermit',
    original_url:
      endpoint +
      '?' +
      Object.keys(expected)
        .map((k) => k + '=' + encodeURIComponent(expected[k][0]))
        .join('&'),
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
