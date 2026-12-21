const url = 'https://gis.kentcountyde.gov/server/rest/services/Parcels/Parcels/FeatureServer/0/query'
const parcel = /^[0-9]-\d{2}-\d{5}-\d{2}-\d{4}-\d{5}$/
function record(data) {
  const f = data.features?.[0],
    a = f?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !parcel.test(a?.Name) ||
    !/[1-9]/.test(a.Name) ||
    a.CAMA !== a.Name.replace(/-/g, '').slice(0, 17) ||
    typeof a.LOCATION !== 'string'
  )
    throw invalidSourceRecord;
  return a
}

// This parcel layer carries one issued permit per participating parcel.
// IssueDate is a month/day/year string, not an ArcGIS timestamp.
function date(raw) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  if (!m) throw Error('Invalid permit date')
  const day = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (day < '1901-01-01' || new Date(day).toISOString().slice(0, 10) !== day)
    throw invalidSourceRecord;
  return day
}
function item(a) {
  if (
    !parcel.test(a.Name) ||
    !Number.isSafeInteger(a.PermitNumber) ||
    a.PermitNumber <= 0 ||
    !Number.isSafeInteger(a.PermitYear) ||
    a.PermitYear < 1901 ||
    a.PermitYear > Number(date(a.IssueDate).slice(0, 4)) ||
    !/^[A-Z0-9-]{1,12}$/.test(a.StructureType || '')
  )
    throw invalidSourceRecord;
  return {
    request_identifier: a.Name,
    PermitNumber: String(a.PermitNumber),
    PermitYear: String(a.PermitYear),
    IssueDate: a.IssueDate,
    StructureType: a.StructureType,
  }
}
function query(where, fields = '*') {
  return { where: [where], outFields: [fields], returnGeometry: ['false'], f: ['json'] }
}
function detail(r) {
  return query(
    "Name='" +
      r.request_identifier +
      "' AND PermitYear=" +
      r.PermitYear +
      ' AND PermitNumber=' +
      r.PermitNumber +
      " AND IssueDate='" +
      r.IssueDate +
      "' AND StructureType='" +
      r.StructureType +
      "'",
  )
}
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const unknown =
  /\b(?:UNK|UNKNOWN|INVALID|UNSPECIFIED|UNLISTED|NOT PROVIDED|TO BE DETERMINED|NOT KNOWN|UNAVAILABLE|UNASSIGNED|UNNAMED|UNDETERMINED|UNADDRESSED|UNDEFINED|NOT (?:AVAILABLE|APPLICABLE|ASSIGNED)|NO (?:STREET|ADDRESS|NAME)|WITHHELD|REDACTED|VARIOUS|MULTIPLE|PENDING|TBD|TBA|NOT FOUND|MISSING|RESTRICTED|ADDRESS UNKNOWN|NONE|NULL|VACANT|TEST|N\/?A|P\.?\s*O\.? BOX)\b/
const suffixes =
  'Rd St Cir Dr Ln Ct Ave Pike Way Blvd Pl Pkwy Ter Sq Aly Hwy Trl Path Run Xing Walk Loop Mews Rdg Bnd Plz Pt Row Grn Vw Cv Ctr Gln Park Ext Tpke Hts Lndg'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function address(line, city = null, postal = null, state = 'DE') {
  // Some records print the unit between house number and street.
  const text = clean(line).replace(/^(\d+[A-Z]?) (APT|UNIT|STE|SUITE) ([A-Z0-9-]+) (.+)$/, '$1 $4 $2 $3')
  const m = /^(.+?)(?:,? (?:APT |UNIT |SUITE |STE |# *)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(text)
  if (!m || unknown.test(text) || /^0+$/.test(m[2])) throw Error('Missing or placeholder street or unit')
  const words = m[1].split(' '),
    number = words.shift()
  const post = words.length > 2 && direction.test(words.at(-1)) ? words.pop() : null
  const raw = words.pop()
  const suffix =
    suffixes.find((s) => s.toUpperCase() === raw) ??
    {
      DRIVE: 'Dr',
      ROAD: 'Rd',
      STREET: 'St',
      AVENUE: 'Ave',
      COURT: 'Ct',
      LANE: 'Ln',
      HIGHWAY: 'Hwy',
      BOULEVARD: 'Blvd',
    }[raw]
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null
  const zip = /^([0-9][0-9][0-9]\d\d)(?:-(\d{4})?)?$/.exec(postal)
  if (
    !/^\d+[A-Z]?$/.test(number) ||
    !/[1-9]/.test(number) ||
    !suffix ||
    !words.length ||
    words.some(
      (w) =>
        /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(w) ||
        !/^[-A-Z0-9']+$/.test(w) ||
        /^(?:APT|STE|SUITE|BLDG|UNIT|LOT)$/.test(w),
    ) ||
    !/[A-Z]/.test(words.join('')) ||
    words.some((w) => /^0+$/.test(w)) ||
    (city !== null && (!/^[A-Z][A-Z '-]+$/.test(city) || unknown.test(city))) ||
    (postal !== null && (!zip || /^(00000|99999)$/.test(zip[1])))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: state,
    county_name: 'Kent',
    city_name: city,
    postal_code: zip?.[1] ?? null,
    plus_four_postal_code: zip?.[2] ?? null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: m[2] ?? null,
    route_number: null,
  }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    req = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'record' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    req.body != null
  )
    throw invalidSourceRecord;
  function verify(q) {
    const actual = req.multiValueQueryString
    if (
      !actual ||
      Object.keys(actual).length !== Object.keys(q).length ||
      Object.keys(q).some((k) => JSON.stringify(q[k]) !== JSON.stringify(actual[k]))
    )
      throw Error('Conflicting record selector')
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'relationship_' + type + '_' + from + '_' + to })
  const source = 'source_http_request_record'
  await writeJson(source, req)
  if (input.capture_documents?.record)
    await link('source_http_request_has_source_document', source, input.capture_documents.record)
  async function entity(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source)
  }

  const a = record(JSON.parse(await readCapture('record'))),
    r = item(a)
  verify(detail(r))
  const site = address(a.LOCATION)
  const target = 'property_improvement'
  const permit = {
    permit_number: r.PermitNumber,
    permit_issue_date: date(r.IssueDate),
    completion_date: null,
    contractor_type: null,
    improvement_type:
      {
        SFD: 'ResidentialConstruction',
        RENO: 'GeneralBuilding',
        RAPD: 'GeneralBuilding',
        RARM: 'GeneralBuilding',
      }[a.StructureType] ?? null,
    improvement_status: { PI: 'Permitted', CL: 'Completed' }[a.PermitStatus] ?? null,
  }
  if (a.StructureType === 'SFD' && /\bnew (?:single family dwelling|sfd)\b/i.test(a.StructureDesc))
    permit.improvement_action = 'New'
  if (a.StructureType === 'RENO' && /alterations/i.test(a.StructureDesc))
    permit.improvement_action = 'Alteration'
  await entity(target, permit)
  await entity('normalized_address', site)
  await link('property_improvement_has_address', target, 'normalized_address')
  await entity('parcel', { parcel_identifier: a.Name })
  await link('parcel_has_property_improvement', 'parcel', target)
  await entity('property', {
    parcel_identifier: a.Name,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await link('property_has_property_improvement', 'property', target)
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
