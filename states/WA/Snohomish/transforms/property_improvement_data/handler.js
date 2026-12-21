const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|PLACE|LN|LANE|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street),
    )
  const unit = clean(sub).replace(/^(?:# ?|UNIT |APT |STE |SUITE )/, '')
  const town = clean(city),
    postal = clean(zip)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /\b(N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE|LOT|BLDG|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(NO ADDRESS|NO SITE|NO SITUS|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNNAMED|UNAVAILABLE|NOT AVAILABLE|INVALID|REDACTED|WITHHELD|NO NAME|TBD|NONE|NULL|N A|NA|UNK|XXX+|VACANT|MULTIPLE|PENDING)\b/.test(
      [m[3], town, unit, m[6]].join(' '),
    ) ||
    (unit && m[6] && m[6] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    /^[-0]+$/.test(unit || m[6]) ||
    (town && !/^[A-Z][A-Z '-]+$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw invalidSourceRecord;
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      COURT: 'Ct',
      PLACE: 'Pl',
      LANE: 'Ln',
    }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || m[6] || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Snohomish',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}
const url = 'https://data.everettwa.gov/resource/3w3u-656c.json'
function date(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT00:00:00\.000$/.test(value) ||
    !Number.isFinite(Date.parse(value + 'Z')) ||
    new Date(value + 'Z').toISOString() !== value + 'Z'
  )
    throw invalidSourceRecord;
  return value.slice(0, 10)
}
function selector(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'issueddate,permitno' ||
    typeof row.permitno !== 'string' ||
    !/^[A-Z]{1,8}\d{4}-\d{3,6}$/.test(row.permitno)
  )
    throw invalidSourceRecord;
  return date(row.issueddate)
}

function check(rows, query) {
  if (!Array.isArray(rows) || rows.length !== 1)
    throw invalidSourceRecord;
  const r = rows[0]
  if (
    r.permitno !== query.permitno ||
    r.issueddate !== query.issueddate ||
    typeof r.siteapn !== 'string' ||
    !/^(?!0+$)\d{14}$/.test(r.siteapn)
  )
    throw Error('Missing or conflicting permit identifiers')
  const m = /^([^,]+), (EVERETT), WA, (98\d{3}(?:-\d{4})?)$/.exec(
    clean(r.siteaddress),
  )
  if (!m) throw Error('Expected a single complete Everett site')
  const site = address(m[1], null, m[2], m[3])
  const desc = clean(r.permitdesc)
  if (/\b(INVALID PERMIT|VOID|CANCELLED|UNITS|SUITES|BLDG)\b/.test(desc))
    throw invalidSourceRecord;
  for (const unit of desc.matchAll(
    /\b(?:UNIT|SUITE|APT|STE)(?:\s*#\s*|\s+)([A-Z]?\d+[A-Z0-9-]*|[A-Z])\b/g,
  ))
    if (unit[1] !== site.unit_identifier) throw invalidSourceRecord;
  return { r, site }
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [c, ...extra] = input.captures.captures
  const req = c.request,
    q = req.multiValueQueryString
  if (
    extra.length ||
    c.name !== 'permit' ||
    req.url !== url ||
    req.method !== 'GET' ||
    Object.keys(q).sort().join() !== 'issueddate,permitno' ||
    !Object.values(q).every((x) => Array.isArray(x) && x.length === 1)
  )
    throw invalidSourceRecord;
  const row = { permitno: q.permitno[0], issueddate: q.issueddate[0] }
  const issued = selector(row)
  const { r, site } = check(JSON.parse(await readCapture('permit')), row)

  const expected =
    url +
    '?permitno=' +
    row.permitno +
    '&issueddate=' +
    encodeURIComponent(row.issueddate)
  if (input.captures.sourceUrl !== expected || !input.capture_documents?.permit)
    throw invalidSourceRecord;
  const applied = r.applieddate ? date(r.applieddate) : null
  if (
    (applied && applied > issued) ||
    (r.approveddate && date(r.approveddate) > issued) ||
    (r.expireddate && date(r.expireddate) < issued)
  )
    throw invalidSourceRecord;
  const types = {
    ELECTRICAL: 'Electrical',
    MECHANICAL: 'MechanicalHVAC',
    PLUMBING: 'Plumbing',
    'RESIDENTIAL BUILDING': 'ResidentialConstruction',
    'COMMERCIAL BUILDING': 'CommercialConstruction',
    'SITE WORK': 'SiteDevelopment',
    'FIRE ALARM': 'FireProtectionSystem',
    'FIRE SPRINKLER': 'FireProtectionSystem',
    'WATER SEWER UTILITY': 'UtilitiesConnection',
  }
  if (!Object.hasOwn(types, r.permittype))
    throw Error('Unsupported permit type')
  let kind = types[r.permittype]
  const sub = clean(r.permitsubtype)
  if (/\bRE-?ROOF\b/.test(sub)) kind = 'Roofing'
  const work = sub + ' ' + clean(r.permitdesc)
  const action = /\b(REPLACE|REPLACEMENT|RE-?ROOF)\b/.test(work)
    ? 'Replacement'
    : /\bREPAIR\b/.test(work)
      ? 'Repair'
      : /\bNEW CONSTRUCTION\b/.test(work)
        ? 'New'
        : null
  const owner = clean(r.contractorname) === 'OWNER'
  const link = (type, from, to) =>
    writeRelationship({
      type,
      from,
      to,
      name: 'relationship_' + from + '_' + to,
    })
  const src = 'source_http_request'
  await writeJson(src, req)
  if (input.capture_documents?.permit)
    await link(
      'source_http_request_has_source_document',
      src,
      input.capture_documents.permit,
    )
  async function emit(k, data) {
    await writeJson(k, data)
    await link(k + '_has_source_http_request', k, src)
  }
  await emit('normalized_address', site)
  const p = 'property_improvement'
  await emit(p, {
    permit_number: r.permitno,
    permit_issue_date: issued,
    application_received_date: applied,
    improvement_type: kind,
    improvement_action: action,

    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: owner ? 'DIY' : null,
    ...(owner ? { is_owner_builder: true } : {}),
  })
  await link('property_improvement_has_address', p, 'normalized_address')
  await emit('parcel', { parcel_identifier: r.siteapn })
  await link('parcel_has_property_improvement', 'parcel', p)
  await emit('file', {
    name: 'City of Everett Trakit permit ' + r.permitno,
    original_url: expected,
  })
  await link('property_improvement_has_file', p, 'file')
  const name = String(r.contractorname ?? '').trim()
  if (
    /\b(LLC|INC|CORP|LTD|COMPANY)\.?$/i.test(name) &&
    !/[;|/:]|\b(?:OWNER|UNKNOWN|TBD|BLANKET)\b/i.test(name) &&
    !/(LLC|INC|CORP)\b.+[A-Za-z]/i.test(name)
  ) {
    await emit('company', { name, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', p, 'company')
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
