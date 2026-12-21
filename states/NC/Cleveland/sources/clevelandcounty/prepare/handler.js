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
    throw Error('Ambiguous or missing Cleveland situs')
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
    throw Error('Invalid permit date')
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
    throw Error('Unexpected county report URL')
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
    throw Error('Unexpected Cleveland permit CSV')
  const result = new Map()
  for (const fields of data) {
    const id = fields[8]
    if (fields.length !== 27 || !/^\d{5,8}$/.test(id) || result.has(id))
      throw Error('Invalid or duplicate permit')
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
async function get(tools, day) {
  const index = await tools.http.request({ url: root + 'departments/building_inspections/', method: 'GET' })
  if (index.status !== 200) throw Error('Permit catalogue HTTP ' + index.status)
  const $ = tools.cheerio.load(index.text())
  const title = months[Number(day.slice(5, 7)) - 1] + ' ' + day.slice(0, 4) + ' CSV'
  const links = $('a[href]')
    .toArray()
    .filter((a) => $(a).text().trim() === title)
  if (links.length !== 1) throw Error('No unique county CSV for ' + title)
  const path = $(links[0]).attr('href').split('?')[0].replace(/ /g, '%20')
  const response = await tools.http.request({ url: checkPath(root + path, day), method: 'GET' })
  if (response.status !== 200) throw Error('Permit CSV HTTP ' + response.status)
  const report = rows(response.text())
  for (const r of report.values())
    if (r.issued.slice(0, 7) !== day.slice(0, 7)) throw Error('Wrong issue month')
  return { report, response }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || date(from) > date(to) || from.slice(0, 7) !== to.slice(0, 7))
    throw Error('Use issue dates within one calendar month')
  const { report } = await get(tools, from)
  const result = []
  for (const [request_identifier, { issued }] of report)
    if (issued >= from && issued <= to) result.push({ request_identifier, issued })
  return result
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join() !== 'issued,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^\d{5,8}$/.test(input.request_identifier)
  )
    throw Error('Expected unchanged listed permit row')
  const { response, report } = await get(tools, date(input.issued))
  permit(report, input.request_identifier, input.issued)
  await tools.capture.save('report', response)
}
