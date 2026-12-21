const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(street, zip, city) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street).toUpperCase(),
    )
  const z = /^(98\d{3})(?:-(\d{4}))?$/.exec(zip)
  if (
    !m ||
    !z ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /^[-0]+$/.test(m[6]) ||
    /\b(UNKNOWN|NO ADDRESS|NO SITUS|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|UNNAMED|UNDETERMINED|REDACTED|WITHHELD|UNNUMBERED|NO NAME|INVALID|NOT AVAILABLE|TBD|PENDING|NONE|NULL|N A|NA|UNK|XXX+|VACANT|APT|STE|SUITE|UNIT|PO BOX|P O BOX)\b/.test(
      [m[3], m[6]].join(' '),
    ) ||
    /\b(N|S|E|W|NE|NW|SE|SW)\b/.test(m[3])
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: city,
    state_code: 'WA',
    county_name: 'King',
    country_code: 'US',
    postal_code: z[1],
    plus_four_postal_code: z[2] || null,
    route_number: null,
  }
}
const url = 'https://data.seattle.gov/resource/76t5-zqzr.json'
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
    Object.keys(row).sort().join() !== 'issueddate,permitnum' ||
    typeof row.permitnum !== 'string' ||
    !/^\d{5,10}(?:-[A-Z0-9]{1,6})?$/.test(row.permitnum)
  )
    throw invalidSourceRecord;
  return date(row.issueddate)
}
function check(rows, query) {
  if (!Array.isArray(rows) || rows.length !== 1)
    throw invalidSourceRecord;
  const r = rows[0]
  if (
    r.permitnum !== query.permitnum ||
    r.issueddate !== query.issueddate ||
    clean(r.originalstate).toUpperCase() !== 'WA' ||
    clean(r.originalcity).toUpperCase() !== 'SEATTLE' ||
    (r.link?.url && r.link.url.split('altId=').pop() !== r.permitnum)
  )
    throw Error('Conflicting permit, issue date or site')
  const site = address(
    r.originaladdress1,
    clean(r.originalzip),
    clean(r.originalcity).toUpperCase(),
  )
  const units = [
    ...clean(r.description)
      .toUpperCase()
      .matchAll(
        /\b(?:UNIT|SUITE|APT|STE)(?:\s*#\s*|\s+)([A-Z]?\d+[A-Z0-9-]*|[A-Z])\b/g,
      ),
  ]
  if (units.some((m) => m[1] !== site.unit_identifier))
    throw invalidSourceRecord;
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
    Object.keys(q).sort().join() !== 'issueddate,permitnum' ||
    !Object.values(q).every((x) => Array.isArray(x) && x.length === 1)
  )
    throw invalidSourceRecord;
  const row = { permitnum: q.permitnum[0], issueddate: q.issueddate[0] }
  const issued = selector(row)
  const { r, site } = check(JSON.parse(await readCapture('permit')), row)
  const applied = r.applieddate ? date(r.applieddate) : null,
    completed = r.completeddate ? date(r.completeddate) : null
  if (
    (applied && applied > issued) ||
    (completed && completed < issued) ||
    (completed && r.statuscurrent !== 'Completed')
  )
    throw Error('Conflicting permit chronology')
  const kind = {
    Building:
      {
        Residential: 'ResidentialConstruction',
        'Non-Residential': 'CommercialConstruction',
      }[r.permitclassmapped] || 'GeneralBuilding',
    Roof: 'Roofing',
    Demolition: 'Demolition',
    Grading: 'SiteDevelopment',
    Mechanical: 'MechanicalHVAC',
    Electrical: 'Electrical',
    Solar: 'Solar',
  }[r.permittypemapped]
  if (!kind) throw Error('Unsupported Seattle permit type')
  let action =
    {
      New: 'New',
      Alteration: 'Alteration',
      Addition: 'Addition',
      Repair: 'Repair',
      Replacement: 'Replacement',
      Demolition: 'Remove',
      'Tenant Improvment': 'Alteration',
    }[r.permittypedesc] || null
  if (kind === 'Demolition') action = 'Remove'
  if (kind === 'Roofing' && /\breplace(?:ment)?\b/i.test(r.description))
    action = 'Replacement'
  if (
    r.permittypedesc === 'Addition/Alteration' &&
    /\b(?:construct alterations|seismic retrofit)\b/i.test(r.description) &&
    !/\baddition\b/i.test(r.description)
  )
    action = 'Alteration'
  if (
    r.permittypedesc === 'Addition/Alteration' &&
    /^construct (?:an )?addition\b/i.test(clean(r.description))
  )
    action = 'Addition'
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
    permit_number: r.permitnum,
    permit_issue_date: issued,
    application_received_date: applied,
    improvement_type: kind,
    improvement_action: action,
    improvement_status:
      {
        Completed: 'Completed',
        Issued: 'Permitted',
        Cancelled: 'Cancelled',
        Canceled: 'Cancelled',
        'On Hold': 'OnHold',
      }[r.statuscurrent] || null,
    completion_date: completed,
    contractor_type: null,
  })
  await link('property_improvement_has_address', p, 'normalized_address')
  const name = clean(r.contractorcompanyname)
  if (
    /\b(LLC|INC|CORP|LTD|ROOFING|CONSTRUCTION|BUILDERS|CONTRACTING|COMPANY)\.?$/i.test(
      name,
    ) &&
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
