const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const valid = (id) => typeof id === 'string' && /^[1-9]\d{0,5}$/.test(id)
function situs(raw, unit = '', city = '', zip = '') {
  const line = clean(raw)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' -]*) (ST|RD|LN|CT|DR|TRL|CIR|BLVD|AVE|PKWY|WAY|PL|HWY|TER|LOOP|PATH|RUN|EXT|CV|PT|XING)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |APT |STE |SUITE |#)\s*([A-Z0-9-]+))?$/.exec(
      line,
    )
  const bad =
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NO NAME|NO STREET|NO SITUS|NONE|NA|N A|UNK|NULL|UNAVAILABLE|VACANT|UNDEFINED|TBD|TBA|PENDING|VARIOUS|NOT AVAILABLE|NOT ASSIGNED|NOT PROVIDED|ADDRESS|MULTIPLE|UNDETERMINED|PLACEHOLDER|PO BOX|P O BOX|AND|OR)\b/
  const separate = clean(unit).replace(/^(?:APT |STE |UNIT |SUITE |#)\s*/, '')
  const key = separate || m?.[6]
  if (
    !m ||
    bad.test(line) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:\d+|UNIT|APT|STE|LOT|SUITE|BLDG)\b/.test(m[3]) ||
    (m[6] && separate && m[6] !== separate) ||
    (clean(unit) && !separate) ||
    (key && (!/^[A-Z0-9][A-Z0-9-]*$/.test(key) || bad.test(key) || /^0+$/.test(key))) ||
    (clean(city) && (!/^[A-Z][A-Z '-]+$/.test(clean(city)) || bad.test(clean(city)))) ||
    (clean(zip) && !/^2[78]\d{3}(?:-?\d{4})?$/.test(clean(zip)))
  )
    throw invalidSourceRecord;
  const plus = clean(zip).replace('-', '').slice(5)
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: key || null,
    route_number: null,
    city_name: clean(city) || null,
    county_name: 'Cleveland',
    state_code: 'NC',
    country_code: 'US',
    postal_code: clean(zip).slice(0, 5) || null,
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}
const root = 'https://www.clevelandcounty.com/main/'
const months = 'January February March April May June July August September October November December'.split(
  ' ',
)
function date(value) {
  if (
    typeof value !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw invalidSourceRecord;
  return value
}
function calendar(v) {
  const m = /^(\d{1,2})(\d{2})(20\d\d)$/.exec(v)
  if (!m) throw Error('Invalid county date')
  return date(m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2])
}
function checkPath(url, day) {
  const path = decodeURIComponent(url.slice(root.length))
  const file = path.split('/').pop()
  if (
    !url.startsWith(root) ||
    !/^Document Center\/(?:Departments\/)?Building Inspections\/(?:uploadfiles\/)?[a-z0-9. -]+\.csv$/i.test(
      path,
    ) ||
    !file.toLowerCase().startsWith(months[Number(day.slice(5, 7)) - 1].slice(0, 3).toLowerCase()) ||
    !file.includes(day.slice(0, 4))
  )
    throw invalidSourceRecord;
  return url
}
function rows(csv) {
  const data = []
  let field = '',
    row = [],
    quoted = false,
    closed = false
  const text = csv.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') + '\n'
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') field += c
      else if (text[i + 1] === '"') {
        field += '"'
        i++
      } else {
        quoted = false
        closed = true
      }
    } else if (c === ',' || c === '\n') {
      row.push(field.trim())
      field = ''
      closed = false
      if (c === '\n') {
        if (row.some(Boolean)) data.push(row)
        row = []
      }
    } else if (closed) throw Error('Invalid CSV after quoted value')
    else if (c === '"') {
      if (field) throw Error('Invalid CSV quote')
      quoted = true
    } else field += c
  }
  if (
    quoted ||
    data.shift()?.join(',') !==
      'Permit Type,Internal Code,Date Applied For X/XX/XXXX,Project Address,Owner/Occupant,Applicant,Cost of Construction,Permit Type,Permit Number,Permit Fee,Internal Code,Internal Code,Internal Code,Internal Code,Internal Code,Date Issued X/XX/XXXX,Town Code,Internal Code,Mailing Address,Internal Code,Fee Paid,Description,Contractor 1,Contractor 2,Contractor 3,Contractor 4,Contractor 5'
  )
    throw invalidSourceRecord;
  const result = new Map()
  for (const fields of data) {
    const id = fields[8]
    if (fields.length !== 27 || !/^\d{5,8}$/.test(id) || result.has(id))
      throw invalidSourceRecord;
    result.set(id, { fields, issued: calendar(fields[15]) })
  }
  if (!result.size) throw Error('Missing permit report rows')
  return result
}
function permit(report, id, issued) {
  const selected = report.get(id)
  if (!selected || selected.issued !== issued) throw Error('Permit or issue date mismatch')
  const f = selected.fields
  const code = f[0],
    work = clean(f[21])
  // Application categories and parcel column match the county's companion Permits Issued Report.
  const kind = {
    A3: /\b(?:SFD|SFR|SINGLE FAMILY)\b/.test(work) ? 'ResidentialConstruction' : 'GeneralBuilding',
    A4: 'CommercialConstruction',
    A5: /\bPOOL\b/.test(work)
      ? 'PoolSpaInstallation'
      : /\bADDITION\b/.test(work)
        ? 'BuildingAddition'
        : 'GeneralBuilding',
    BPE: 'Electrical',
    BPM: 'MobileHomeRV',
    BPP: 'Plumbing',
    BPH: 'MechanicalHVAC',
  }[code]
  if (!kind || f[7] !== (code === 'BPM' ? 'MH' : 'BP') || !/^\d+(?:\.\d+)?$/.test(f[9]))
    throw Error('Unexpected permit class or fee')
  const applied = calendar(f[2])
  if (applied > issued) throw Error('Contradictory dates')
  const action =
    code === 'A3'
      ? 'New'
      : /\b(?:REPLAC(?:E|EMENT|ING)|CHANGE ?OUT)\b/.test(work)
        ? 'Replacement'
        : /\bREPAIR\b/.test(work)
          ? 'Repair'
          : /\bADDITION\b/.test(work)
            ? 'Addition'
            : /\bREMODEL\b/.test(work)
              ? 'Alteration'
              : null
  const improvement = {
    permit_number: id,
    application_received_date: applied,
    permit_issue_date: issued,
    improvement_type: kind,
    improvement_status: 'Permitted',
    improvement_action: action,
    fee: Number(f[9]),
    completion_date: null,
    contractor_type: null,
  }
  const contractors = f.slice(22).map(clean).filter(Boolean)
  if (contractors.length && contractors.every((s) => s === 'OWNER') && clean(f[5]) === 'OWNER') {
    improvement.is_owner_builder = true
    improvement.contractor_type = 'DIY'
  }
  const companies = [
    ...new Set(
      contractors.filter(
        (s) =>
          /\b(?:LLC|INC|CORP|LTD|COMPANY|ELECTRIC|ENERGY SOLUTIONS|HEATING & AIR)\.?$/.test(s) &&
          s.length < 30,
      ),
    ),
  ]
  const parcel = valid(f[17]) ? f[17] : null
  return { address: situs(f[3]), parcel, improvement, companies, work }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const req = caps[0]?.request
  if (
    caps.length !== 1 ||
    caps[0].name !== 'report' ||
    req.method !== 'GET' ||
    Object.keys(req.multiValueQueryString || {}).length
  )
    throw Error('Unexpected permit capture')
  const report = rows(await readCapture('report'))
  const id = input.captures.request_identifier
  for (const r of report.values()) checkPath(req.url, r.issued)
  const { address, improvement, parcel, companies, work } = permit(report, id, report.get(id)?.issued)
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  async function put(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', req)
  await put('normalized_address', address)
  await put('property_improvement', improvement)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (parcel) {
    await put('parcel', { parcel_identifier: parcel })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  }
  await put('file', {
    name: 'Cleveland County issued permit report ' + improvement.permit_issue_date.slice(0, 7),
    original_url: req.url,
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
  for (const [i, name] of companies.entries()) {
    const company = await put('company', { name, sunbiz_document_number: null }, 'company_' + i)
    await link('property_improvement_has_contractor', 'property_improvement', company)
  }
  const utility = Object.fromEntries(
    'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues'
      .split(' ')
      .map((k) => [k, null]),
  )
  if (/\bHEAT PUMP\b/.test(work)) utility.heating_system_type = 'HeatPump'
  if (/\bGAS FURNACE\b/.test(work)) utility.heating_system_type = 'GasFurnace'
  const tons = [...work.matchAll(/\b(\d+(?:\.\d+)?)( 1\/2)?[ -]*TONS?\b/g)]
  if (tons.length === 1 && improvement.improvement_type === 'MechanicalHVAC')
    utility.hvac_capacity_tons = Number(tons[0][1]) + (tons[0][2] ? 0.5 : 0)
  const amps = work.match(/\bPANEL (\d+) ?A(?:MP)?\b/)
  if (amps) utility.electrical_panel_capacity = amps[1] + ' Amp'
  if (Object.values(utility).some((v) => v != null)) {
    await put('utility', utility)
    await link('property_improvement_has_utility', 'property_improvement', 'utility')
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
