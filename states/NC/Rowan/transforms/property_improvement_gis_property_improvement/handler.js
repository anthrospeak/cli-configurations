const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
const valid = (id) => typeof id === 'string' && /^(?!0+ ?0+$)\d{3}[ A-Z0-9]\d{3}[A-Z0-9]{0,5}$/.test(id)
function address(value, unit = '') {
  const line = upper(value)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]+?) (RD|ST|AV|AVE|BLVD|LN|CT|HWY|WAY|TRL|CIR|DR|PT|TER|PL|PKWY|LOOP|XING|PATH|RUN|CV|EXT|TRCE|ALY|BND|RIDGE|RDG|SQ|WALK)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |#)\s*([A-Z0-9-]+))?$/.exec(
      line,
    )
  const extra = upper(unit).replace(/^(?:APT |UNIT |STE |SUITE |#)\s*/, '')
  if (
    !m ||
    /^99999/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:PO BOX|P O BOX|UNKNOWN|NONE|NULL|NA|UNNAMED|UNASSIGNED|UNAVAILABLE|TBD|TBA|UNK|N A|NOT ASSIGNED|NOT AVAILABLE|NO NAME|NO ADDRESS|MULTIPLE|MISSING|UNDEFINED|REDACTED|PENDING|VACANT|VARIOUS|UNDETERMINED|TEST|INVALID)\b/.test(
      line + ' ' + extra,
    ) ||
    /\b(?:APT|STE|SUITE|UNIT|BLDG|LOT|OR|AND|\d+)\b/.test(m[3]) ||
    (m[6] && extra && m[6] !== extra) ||
    (clean(unit) && !extra) ||
    ((extra || m[6]) && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(extra || m[6]))
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_name: m[3],
    street_pre_directional_text: m[2] || null,
    street_post_directional_text: m[5] || null,
    street_suffix_type: { AV: 'Ave', RIDGE: 'Rdg' }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase(),
    unit_identifier: extra || m[6] || null,
    city_name: null,
    county_name: 'Rowan',
    state_code: 'NC',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
  }
}
const url =
  'https://gis.rowancountync.gov/arcgis/rest/services/Public/Building_Permits/MapServer/6/query'
const number = (v) => typeof v === 'string' && /^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(v)
function day(t) {
  if (!Number.isSafeInteger(t) || t < Date.UTC(2007, 0)) throw invalidSourceRecord;
  const y = new Date(t).getUTCFullYear()
  const sunday = (m, d, h) => Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  return new Date(t - (t >= sunday(2, 8, 7) && t < sunday(10, 1, 6) ? 4 : 5) * 3600000)
    .toISOString()
    .slice(0, 10)
}
const query = (r) => ({
  where: ["sPermitNum='" + r.sPermitNum + "' AND sPacelNum='" + r.sPacelNum + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
function check(r) {
  if (
    !number(r?.sPermitNum) ||
    !valid(r.sPacelNum) ||
    Object.keys(r).sort().join() !== 'dIssued,sPacelNum,sPermitNum'
  )
    throw Error('Use only the issued permit list row')
  day(r.dIssued)
}
function verify(data, r) {
  check(r)
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (p.TypeName !== 'Permit' || !p.PermitType || Object.keys(r).some((k) => r[k] !== p[k]))
    throw invalidSourceRecord;
  const a = address(
    [p.sAddress1, p.sPreDirection, p.sAddress2, p.sStreetT].map(upper).filter(Boolean).join(' '),
  )
  if (
    a.street_number !== upper(p.sAddress1) ||
    upper(a.street_pre_directional_text) !== upper(p.sPreDirection) ||
    a.street_name !== upper(p.sAddress2) ||
    upper(a.street_suffix_type) !== upper(p.sStreetT).replace(/^AV$/, 'AVE')
  )
    throw Error('Inconsistent street')
  return { p, a }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const docs = input.captures.captures,
    c = docs[0],
    q = c?.request?.multiValueQueryString
  const m = /^sPermitNum='([^']+)' AND sPacelNum='([^']+)'$/.exec(q?.where?.[0]),
    d = /^issued-(\d+)$/.exec(c?.name)
  if (!m || !d || docs.length !== 1 || c.request.url !== url || c.request.method !== 'GET')
    throw Error('Missing permit query')
  const row = { sPermitNum: m[1], sPacelNum: m[2], dIssued: Number(d[1]) }
  if (
    Object.keys(q).length !== 4 ||
    Object.entries(query(row)).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(q[k]))
  )
    throw invalidSourceRecord;
  const { p, a } = verify(JSON.parse(await readCapture(c.name)), row)
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function put(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', c.request)
  const type = {
    Mechanical: 'MechanicalHVAC',
    Electrical: 'Electrical',
    Residential: 'ResidentialConstruction',
    Commercial: 'CommercialConstruction',
    Plumbing: 'Plumbing',
    Demolition: 'Demolition',
    Sign: 'GeneralBuilding',
  }[p.PermitType]
  if (!type) throw Error('Unsupported permit type')
  const work = upper(p.sName_Workclass)
  const status =
    {
      ACTIVE: 'Permitted',
      FINAL: 'Completed',
      COMPLETED: 'Completed',
      CANCELLED: 'Cancelled',
      ISSUED: 'Permitted',
      'ON HOLD': 'OnHold',
    }[upper(p.sName)] || null
  const action = /^\.?NEW$/.test(work)
    ? 'New'
    : /REPLACE|RES CHANGE|CHANGE OUT/.test(work)
      ? 'Replacement'
      : /ALTER|REMODEL/.test(work)
        ? 'Alteration'
        : /REPAIR/.test(work)
          ? 'Repair'
          : /ADDITION/.test(work)
            ? 'Addition'
            : null
  const issue = day(p.dIssued),
    applied = p.AppDate ? day(p.AppDate) : null,
    closed = p.dtFinaled ? day(p.dtFinaled) : null
  if ((applied && applied > issue) || (closed && closed < issue)) throw Error('Conflicting permit dates')
  const key = 'property_improvement'
  await put(key, {
    permit_number: p.sPermitNum,
    permit_issue_date: issue,
    improvement_type: type,
    improvement_status: status,
    improvement_action: action,
    completion_date: null,
    contractor_type: null,
    ...(applied ? { application_received_date: applied } : {}),
    ...(closed ? { permit_close_date: closed } : {}),
  })
  await put('normalized_address', a)
  await link('property_improvement_has_address', key, 'normalized_address')
  await put('parcel', { parcel_identifier: p.sPacelNum })
  await link('parcel_has_property_improvement', 'parcel', key)
  await put('property', {
    parcel_identifier: p.sPacelNum,
    property_legal_description_text: null,
    property_type: 'LandParcel',
  })
  await link('property_has_property_improvement', 'property', key)
  await put('file', {
    document_type: 'BuildingPermit',
    name: p.sPermitNum + ' ' + p.PermitType,
    original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
  })
  await link('property_improvement_has_file', key, 'file')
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
