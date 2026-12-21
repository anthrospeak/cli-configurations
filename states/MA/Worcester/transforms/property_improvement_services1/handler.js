// City of Worcester, MA, Department of Inspectional Services. Public permit tables.
const base =
  'https://services1.arcgis.com/j8dqo2DJE7mVUBU1/arcgis/rest/services/'
const trades = {
  B: 'Building',
  E: 'Electrical',
  G: 'Gas',
  M: 'Mechanical',
  P: 'Plumbing',
}
function endpoint(code) {
  if (!Object.hasOwn(trades, code)) throw Error('Unexpected permit series')
  return (
    base +
    (code === 'P' ? 'Plumbings' : trades[code]) +
    '_Permits/FeatureServer/0/query'
  )
}
function day(value) {
  if (
    typeof value !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw invalidSourceRecord;
  return value
}
function iso(s) {
  const m = typeof s === 'string' && /^(\d{1,2})\/(\d{1,2})\/(20\d\d)$/.exec(s)
  if (!m) throw Error('Invalid permit date')
  return day(m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0'))
}
function identifier(id) {
  if (typeof id !== 'string' || !/^([BEGMP])-\d{2}-\d{1,9}$/.test(id))
    throw invalidSourceRecord;
  return id
}
function query(id) {
  return {
    where: ["Record__='" + identifier(id) + "'"],
    outFields: ['*'],
    f: ['json'],
  }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((x) => x.attributes)
}
function check(r, code) {
  const id = identifier(r.Record__)
  if (id[0] !== code || r.Record_Type !== trades[code] + ' Permit')
    throw invalidSourceRecord;
  return { request_identifier: id, issued: iso(r.Permit_License_Issued_Date) }
}
function permit(data, id) {
  const result = rows(data),
    r = result[0]
  if (
    result.length !== 1 ||
    check(r, id[0]).request_identifier !== id ||
    !Number.isSafeInteger(r.ObjectId) ||
    r.ObjectId <= 0
  )
    throw invalidSourceRecord;
  return r
}
const clean = (s) =>
  s == null ? '' : String(s).trim().toUpperCase().replace(/\s+/g, ' ')
const bad =
  /\b(?:UNKNOWN|UNNAMED|NO NAME|UNKN|NA|NOT APPLICABLE|UNDEVELOPED|NOT PROVIDED|TBA|PENDING|UNASSIGNED|UNAVAILABLE|UNDETERMINED|UNDEFINED|VARIOUS|MULTIPLE|NONE|NULL|NO ADDRESS|NO STREET|NOT AVAILABLE|NOT ASSIGNED|VACANT|TBD|UNK|PO BOX|N\/A)\b/
function streetParts(raw) {
  const tokens = raw.replace(/\./g, '').split(' ')
  const dir = /^(?:[NS][EW]?|[EW])$/
  const post =
    tokens.length > 2 && dir.test(tokens.at(-1)) ? tokens.pop() : null
  const suffixes = {
    STREET: 'St',
    ST: 'St',
    AVE: 'Ave',
    AV: 'Ave',
    AVENUE: 'Ave',
    ROAD: 'Rd',
    RD: 'Rd',
    DRIVE: 'Dr',
    DR: 'Dr',
    COURT: 'Ct',
    CT: 'Ct',
    CIRCLE: 'Cir',
    CIR: 'Cir',
    LANE: 'Ln',
    LN: 'Ln',
    PLACE: 'Pl',
    PL: 'Pl',
    WAY: 'Way',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    TERRACE: 'Ter',
    TER: 'Ter',
    PARKWAY: 'Pkwy',
    PKWY: 'Pkwy',
    HIGHWAY: 'Hwy',
    HWY: 'Hwy',
    TRAIL: 'Trl',
    TRL: 'Trl',
    SQUARE: 'Sq',
    SQ: 'Sq',
    PATH: 'Path',
    LOOP: 'Loop',
    PIKE: 'Pike',
    TURNPIKE: 'Tpke',
    TPKE: 'Tpke',
    EXT: 'Ext',
  }
  const suffix = tokens.length > 1 ? suffixes[tokens.at(-1)] : null
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && dir.test(tokens[0]) ? tokens.shift() : null
  const name = tokens.join(' ')
  if (
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(name) ||
    tokens.some((t) => dir.test(t)) ||
    /\b(?:APT|UNIT|SUITE|STE|REAR|LOT|BLDG|FLOOR|UNITS|UNKN|NA)\b| \d+$/.test(
      name,
    ) ||
    (!suffix && tokens.length > 1)
  )
    throw invalidSourceRecord;
  return {
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
  }
}
function address(value) {
  // The work address is the sole situs field on these tables.
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (.+?) (WORCESTER) (MA) (016(?:0[1-9]|10|13|14|15|53|54|55))(?:-(\d{4}))?$/.exec(
      clean(value),
    )
  if (!m || bad.test(m[2]))
    throw Error('Missing or conflicting Worcester permit address')
  // A named building can be an explicit secondary location on campus.
  const unit =
    /^(.+?) UNIT ([A-Z][A-Z'-]*(?: [A-Z][A-Z'-]*){0,3} (?:HALL|HOUSE|CENTER|BUILDING))$/.exec(
      m[2],
    ) ||
    /^(.+?) (?:#\s*|(?:APT|UNIT|SUITE|STE) #?)([0-9A-Z]+(?:-[0-9A-Z]+)?)$/.exec(
      m[2],
    )
  if (
    unit &&
    (/^(0+|UNIT|APT|STE|REAR|SUITE)$/.test(unit[2]) || bad.test(unit[2]))
  )
    throw invalidSourceRecord;
  const parts = streetParts(unit ? unit[1] : m[2])
  if (!parts.street_suffix_type) throw Error('Incomplete permit street')
  return {
    street_number: m[1],
    ...parts,
    unit_identifier: unit?.[2] || null,
    city_name: m[3],
    state_code: m[4],
    county_name: 'Worcester',
    country_code: 'US',
    postal_code: m[5],
    plus_four_postal_code: m[6] || null,
    route_number: null,
  }
}
function improvement(r) {
  const code = r.Record__[0],
    work = clean(r.Permit_For)
  let type = {
    B: 'GeneralBuilding',
    E: 'Electrical',
    G: 'GasInstallation',
    M: 'MechanicalHVAC',
    P: 'Plumbing',
  }[code]
  if (code === 'B') {
    const specific = {
      ADDITION: 'BuildingAddition',
      DEMOLITION: 'Demolition',
      FENCE: 'Fencing',
      'FIRE ALARM SYSTEMS': 'FireProtectionSystem',
      'MOVING OF BUILDING': 'StructureMove',
      'POOL - PRIVATE PROPERTY': 'PoolSpaInstallation',
      ROOFING: 'Roofing',
      SIDING: 'ExteriorOpeningsAndFinishes',
      'TEMPORARY MOBILE HOME': 'MobileHomeRV',
    }
    if (Object.hasOwn(specific, work)) type = specific[work]
    if (work === 'NEW CONSTRUCTION') {
      if (/FAMILY DWELLING|^RESIDENTIAL$/.test(clean(r.Occupancy_Type)))
        type = 'ResidentialConstruction'
      if (clean(r.Occupancy_Type) === 'COMMERCIAL')
        type = 'CommercialConstruction'
    }
  }
  if (code === 'M' && /FIRE ALARM|SPRINKLER|ANSUL/.test(work))
    type = 'FireProtectionSystem'
  if (!['Active', 'Complete'].includes(r.Record_Status))
    throw Error('Unexpected permit status')
  const p = {
    permit_number: r.Record__,
    permit_issue_date: iso(r.Permit_License_Issued_Date),
    improvement_type: type,
    improvement_status:
      r.Record_Status === 'Complete' ? 'Completed' : 'Permitted',
    completion_date: null,
    contractor_type: null,
  }
  if (r.Date_Submitted && r.Date_Submitted !== 'N/A') {
    p.application_received_date = iso(r.Date_Submitted)
    if (p.application_received_date > p.permit_issue_date)
      throw Error('Application after issue')
  }
  if (/^(?:MECHANICAL: )?NEW /.test(work)) p.improvement_action = 'New'
  if (/^REPLACEMENT /.test(work)) p.improvement_action = 'Replacement'
  if (work === 'ADDITION') p.improvement_action = 'Addition'
  if (work === 'DEMOLITION') p.improvement_action = 'Remove'
  if (work === 'MISCELLANEOUS MECHANICAL REPAIRS')
    p.improvement_action = 'Repair'
  if (/^MECHANICAL: .*ALTERATION/.test(work))
    p.improvement_action = 'Alteration'
  return p
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const id = identifier(input.captures.request_identifier)
  const caps = input.captures.captures,
    req = caps[0]?.request
  const q = req?.multiValueQueryString,
    expected = query(id),
    url = endpoint(id[0])
  if (
    caps.length !== 1 ||
    caps[0].name !== 'permit' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]),
    )
  )
    throw invalidSourceRecord;
  const r = permit(JSON.parse(await readCapture('permit')), id)
  const site = address(r.Address)
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  )
  await emit('property_improvement', improvement(r))
  await emit('normalized_address', site)
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await emit('file', {
    name:
      'City of Worcester, MA - Department of Inspectional Services - ' +
      id +
      '.json',
    original_url:
      url + '?where=Record__%3D%27' + id + '%27&outFields=%2A&f=json',
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  const parcel = clean(r.MBL)
  if (parcel && parcel !== 'N/A') {
    if (
      !/^\d{2}-[A-Z0-9]{3}-[A-Z0-9]+(?:[+-][A-Z0-9]+)*$/.test(parcel) ||
      !/[1-9]/.test(parcel)
    )
      throw invalidSourceRecord;
    await emit('parcel', { parcel_identifier: parcel })
    await link(
      'parcel_has_property_improvement',
      'parcel',
      'property_improvement',
    )
    const occupancy = clean(r.Occupancy_Type)
    if (
      [
        'RESIDENTIAL',
        'COMMERCIAL',
        '1 OR 2 FAMILY DWELLING',
        '3+ FAMILY OR MULTI FAMILY DWELLING',
        'COMMERCIAL / MIXED USE',
        'COMMERCIAL / INDUSTRIAL',
      ].includes(occupancy)
    ) {
      const property = {
        parcel_identifier: parcel,
        property_type: site.unit_identifier ? 'Unit' : 'Building',
        property_legal_description_text: null,
      }
      if (occupancy === 'COMMERCIAL')
        property.property_usage_type = 'Commercial'
      if (occupancy === 'RESIDENTIAL' || occupancy.endsWith('FAMILY DWELLING'))
        property.property_usage_type = 'Residential'
      await emit('property', property)
      await link(
        'property_has_property_improvement',
        'property',
        'property_improvement',
      )
    }
  }
  // The contractor field can combine a person, a business and a license.
  // Preserve only clear company names. This relationship requires a company.
  const firm = clean(r.Contractor_Name)
  if (
    !bad.test(firm) &&
    /\b(?:LLC|INC|CORP|LTD|LLP)\.?$/.test(firm) &&
    (/^[A-Z] & [A-Z] /.test(firm) ||
      /^[A-Z0-9'-]+ (?:MECHANICAL|ELECTRIC|CONSTRUCTION|PLUMBING|ROOFING|BUILDERS)\b/.test(
        firm,
      ))
  ) {
    await emit('company', {
      name: r.Contractor_Name.trim(),
      sunbiz_document_number: null,
    })
    await link(
      'property_improvement_has_contractor',
      'property_improvement',
      'company',
    )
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
