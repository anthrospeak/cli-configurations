const host = 'https://berkeleycountysc.gov/permitdata/'
function date(s) {
  if (
    typeof s !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(s) ||
    !Number.isFinite(Date.parse(s)) ||
    new Date(s).toISOString().slice(0, 10) !== s ||
    s < '2025-07-01' ||
    s > '2027-06-30'
  )
    throw invalidSourceRecord;
  return s
}
function year(day) {
  return Number(day.slice(0, 4)) - (day.slice(5, 7) < '07' ? 1 : 0)
}
function printed(raw) {
  const m = raw
    .trim()
    .match(/^([A-Z][a-z]{2}) +(\d{1,2}) (\d{4}) +\d{1,2}:\d\d[AP]M$/)
  if (!m) throw Error('Missing or malformed permit date')
  const month =
    'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(m[1]) +
    1
  const iso =
    m[3] + '-' + String(month).padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (new Date(iso).toISOString().slice(0, 10) !== iso)
    throw invalidSourceRecord;
  return iso
}
function parse(text) {
  // Quoted descriptions can have embedded newlines, commas and escaped quotes.
  const rows = []
  let row = [],
    field = '',
    quoted = false
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n'
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = !quoted
    } else if (!quoted && (ch === ',' || ch === '\n')) {
      row.push(field.replace(/\r$/, ''))
      field = ''
      if (ch === '\n') {
        if (row.length > 1 || row[0]) rows.push(row)
        row = []
      }
    } else field += ch
  }
  const header = rows.shift()
  // These editions advertise two trailing fields (contractor ZIP and voice)
  // which are absent from actual data rows.
  if (
    quoted ||
    header?.join(',') !==
      'PickupDate,FileDate,PermitNumber,ProjDescription,ConstType1,UseDesc,ParcelNumber,Zoning,FloodInfo,ParcelAddress,ParcelCity,ParcelState,ParcelZip,OwnerName,OwnerStreet1,OwnerStreet2,OwnerCity,OwnerState,OwnerZip,ApplicantName,ApplicantCompany,ApplicantAddress1,ApplicantAddress2,ApplicantCity,ApplicantState,ApplicantZip,ContractorsMainCompany,ContractorsMainAddress1,ContractorsMainAddress2,ContractorsMainCity,ContractorsMainState,ContractorsMainZip,ContractorsMainVoice' ||
    !rows.length ||
    rows.some((r) => ![31, 33].includes(r.length) || !r[2])
  )
    throw invalidSourceRecord;
  return rows
}
function select(rows, number, day) {
  const hits = rows.filter((r) => r[2] === number)
  if (hits.length !== 1 || printed(hits[0][0]) !== day)
    throw Error('Permit missing, repeated or changed')
  return hits[0]
}
const norm = (s) =>
  String(s ?? '')
    .trim()
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  LN: 'Ln',
  LANE: 'Ln',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  ST: 'St',
  STREET: 'St',
  TRL: 'Trl',
  TRAIL: 'Trl',
  PL: 'Pl',
  PLACE: 'Pl',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  TER: 'Ter',
  RUN: 'Run',
  LOOP: 'Loop',
  XING: 'Xing',
  TR: 'Trl',
  PASS: 'Pass',
  ALY: 'Aly',
  PATH: 'Path',
  WALK: 'Walk',
  CV: 'Cv',
  PT: 'Pt',
  BND: 'Bnd',
}
function siteAddress(raw) {
  if (typeof raw !== 'string') throw Error('Expected a site street')
  const line = norm(raw)
  const unit = line.match(/,? (?:APT|UNIT|STE|SUITE|#) *([A-Z0-9-]+)$/)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const street_post_directional_text = dir(parts.at(-1))
  if (street_post_directional_text) parts.pop()
  const route = /^(?:US |SC )?(?:HWY|HIGHWAY) ([1-9]\d{0,3}[A-Z]?)$/.exec(
    parts.join(' '),
  )
  const street_suffix_type = route ? null : suffix[parts.pop()]
  const street_pre_directional_text = parts.length > 1 ? dir(parts[0]) : null
  if (street_pre_directional_text) parts.shift()
  const street_name = parts.join(' ')
  if (
    !route &&
    parts
      .slice(0, -1)
      .some((word, i) => suffix[word] && /^\d/.test(parts[i + 1]))
  )
    throw Error('Multiple numbered streets')
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(street_number) ||
    (!route && !street_suffix_type) ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    /\b(?:NOT APPLICABLE|PENDING|NOT SET|ADDRESS UNKNOWN|UNDEFINED|UNDEVELOPED|NO NAME|UNASSIGNED|NOT KNOWN|NO SITE|NONUMBER|UNSPECIFIED|INVALID|TEST|UNKNOWN|UNK|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:UNKNOWN|NONE|NULL|TBD|0+|NA|UNASSIGNED|N-A)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'Berkeley',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_pre_directional_text,
    street_post_directional_text,
    street_suffix_type,
    unit_identifier: unit?.[1] || null,
    route_number: route?.[1] || null,
  }
}

async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  const requests = {}
  const link = (type, from, to) =>
    writeRelationship({
      type,
      name: ('rel_' + from + '_' + to).replace(/-/g, '_'),
      from,
      to,
    })
  for (const { name, request } of captures) {
    requests[name] = request
    const key = 'source_http_request_' + name.replace(/-/g, '_')
    await writeJson(key, request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
  }
  async function emit(type, key, value, source) {
    await writeJson(key, value)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_' + source.replace(/-/g, '_'),
    )
  }

  const source = captures[0].name
  const m = source.match(/^permit-(\d{4}-\d\d-\d\d)-([a-z0-9-]+)$/)
  if (
    captures.length !== 1 ||
    !m ||
    requests[source].method !== 'GET' ||
    requests[source].url !== host + 'fy' + year(date(m[1])) + '.csv'
  )
    throw invalidSourceRecord;
  const r = select(parse(await readCapture(source)), m[2].toUpperCase(), m[1])
  const id = r[6].trim()
  const site = siteAddress(r[9])
  const city = norm(r[10])
  const zip = r[12].trim().match(/^(29\d{3})(?:-?(\d{4}))?$/)
  if (
    !/^\d{10}$/.test(id) ||
    /^0+$/.test(id) ||
    norm(r[11]) !== 'SC' ||
    !zip ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    /^(?:UNKNOWN|NONE|NULL|TBD|UNASSIGNED|NA)$/.test(city)
  )
    throw invalidSourceRecord;
  Object.assign(site, {
    city_name: city,
    postal_code: zip[1],
    plus_four_postal_code: zip[2] || null,
  })
  const filed = printed(r[1])
  if (filed > m[1]) throw Error('Permit pickup predates filing')
  const desc = norm(r[3]),
    kind = norm(r[4])
  const pool = r[2].startsWith('PO-') && /POOL|SPA/.test(desc)
  const improvement_type = pool
    ? 'PoolSpaInstallation'
    : kind === 'ROOFING ONLY'
      ? 'Roofing'
      : kind === 'WINDOWS ONLY'
        ? 'ExteriorOpeningsAndFinishes'
        : kind === 'ADDITION'
          ? 'BuildingAddition'
          : /\bSOLAR\b/.test(desc)
            ? 'Solar'
            : /^RES-/.test(r[2])
              ? 'ResidentialConstruction'
              : /^COMM-/.test(r[2])
                ? 'CommercialConstruction'
                : 'GeneralBuilding'
  const improvement_action = /\b(REPLACE|RE-?ROOF(?:ING)?|REPLACEMENT)\b/.test(
    desc,
  )
    ? 'Replacement'
    : kind === 'REPAIR'
      ? 'Repair'
      : kind === 'ADDITION'
        ? 'Addition'
        : kind === 'RE-MODEL'
          ? 'Alteration'
          : kind === 'NEW' ||
              /^NEW\b/.test(desc) ||
              (pool && /INSTALL/.test(desc))
            ? 'New'
            : null
  await emit(
    'property_improvement',
    'property_improvement',
    {
      permit_number: r[2],
      improvement_type,
      improvement_action,
      improvement_status: 'Permitted',
      contractor_type: /\(GC *\d+\)$/i.test(r[26].trim())
        ? 'GeneralContractor'
        : null,
      application_received_date: filed,
      permit_issue_date: null,
      completion_date: null,
    },
    source,
  )
  await emit('normalized_address', 'normalized_address', site, source)
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  )
  await emit('parcel', 'parcel', { parcel_identifier: id }, source)
  await link(
    'parcel_has_property_improvement',
    'parcel',
    'property_improvement',
  )
  const contractor = r[26].trim()
  const license = contractor.match(/\(((?:GC|RBB|RBS|RB|SC) *\d+)\)$/i)
  const name = contractor.replace(/\((?:[A-Z]+ *)?\d+\)$/i, '').trim()
  if (
    /\b(?:LLC|INC|CORP|LTD|COMPANY|CONSTRUCTION|BUILDERS|ROOFING)\b/i.test(name)
  ) {
    await emit(
      'company',
      'company',
      { name, sunbiz_document_number: null },
      source,
    )
    await link(
      'property_improvement_has_contractor',
      'property_improvement',
      'company',
    )
    if (license) {
      await emit(
        'license',
        'license',
        { license_identifier: license[1] },
        source,
      )
      await link('contractor_has_license', 'company', 'license')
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
