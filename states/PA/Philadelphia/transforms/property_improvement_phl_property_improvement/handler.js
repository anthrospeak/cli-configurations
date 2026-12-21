function check(ok, message) {
  if (!ok) throw new Error(message)
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const account = (v) => typeof v === 'string' && /^(?!0{9})\d{9}$/.test(v)
const unknown =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|VACANT|UNAVAILABLE|UNDEFINED|NONE|NULL|NO ADDRESS|NO SITUS|MISSING|PLACEHOLDER|NA|NOT ASSIGNED|NOT AVAILABLE|REDACTED|TBD|PENDING|WITHHELD|NO NAME)\b/
function site(raw, unit, zip) {
  const m = /^([1-9]\d*[A-Z]?(?:-\d+[A-Z]?)?) (.+?)(?: (?:#\s*|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
    clean(raw),
  )
  check(m && !unknown.test(m[2]), 'Missing or placeholder property street')
  const words = m[2].split(' ')
  const pre = words.length >= 3 && /^(N|S|E|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : null
  const tail = words.pop()
  const suffix =
    'St Ave Blvd Rd Dr Pkwy Ter Ln Way Pl Ct Cir Sq Aly Pike Hwy Walk Trl Row Plz Path Mews Mall Cres Pass Grn Run Park'
      .split(' ')
      .find((x) => x.toUpperCase() === tail)
  const name = words.join(' ')
  check(
    suffix &&
      /^[A-Z0-9 '-]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|STE|SUITE|BLDG|AND|ADDRESS|BOX|N|S|E|W)\b|\b(?:ST|AVE|RD|DR|BLVD) \d/.test(name),
    'Ambiguous street',
  )
  const u = clean(unit) || m[3] || null
  check(
    !u ||
      (/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(u) && !/^0+$/.test(u) && !unknown.test(u) && (!m[3] || m[3] === u)),
    'Conflicting unit',
  )
  const z = /^(191\d{2})(?:-?(\d{4}))?$/.exec(clean(zip))
  check(!clean(zip) || z, 'Invalid situs ZIP')
  return {
    street_number: m[1],
    street_name: name,
    street_pre_directional_text: pre,
    street_suffix_type: suffix,
    street_post_directional_text: null,
    unit_identifier: u,
    city_name: null,
    county_name: 'Philadelphia',
    state_code: 'PA',
    country_code: 'US',
    postal_code: z?.[1] || null,
    plus_four_postal_code: z?.[2] || null,
    route_number: null,
  }
}

function day(s) {
  check(
    typeof s === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(s) &&
      s >= '1700-01-01' &&
      s < '2100-01-01' &&
      !['1899-12-30', '1900-01-01', '1970-01-01'].includes(s) &&
      Number.isFinite(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s,
    'Invalid calendar date',
  )
  return s
}

const url = 'https://phl.carto.com/api/v2/sql'
function rows(data) {
  check(
    !data.error && Array.isArray(data.rows) && data.total_rows === data.rows.length,
    'Invalid CARTO response',
  )
  return data.rows
}

const types = {
  Building: 'GeneralBuilding',
  'Residential Building': 'ResidentialConstruction',
  Electrical: 'Electrical',
  Demolition: 'Demolition',
  'Fire Suppression': 'FireProtectionSystem',
  Mechanical: 'MechanicalHVAC',
  Plumbing: 'Plumbing',
  'Site / Utility Permit': 'SiteDevelopment',
  'General Permit Minor': 'GeneralBuilding',
}
const issued = "to_char(permitissuedate AT TIME ZONE 'America/New_York','YYYY-MM-DD')"
function key(row) {
  check(
    typeof row?.permitnumber === 'string' &&
      /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(row.permitnumber) &&
      /\d/.test(row.permitnumber),
    'Invalid L&I permit number',
  )
  return { permit_number: row.permitnumber, issued: day(row.issue_day) }
}
function query(k) {
  return {
    q: [
      'SELECT *, ' +
        issued +
        " AS issue_day, to_char(permitcompleteddate AT TIME ZONE 'America/New_York','YYYY-MM-DD') AS close_day FROM permits WHERE permitnumber='" +
        k.permit_number +
        "' AND " +
        issued +
        "='" +
        k.issued +
        "'",
    ],
  }
}
function permit(data, k) {
  const records = rows(data),
    r = records[0]
  check(
    records.length === 1 &&
      Object.hasOwn(types, r.permittype) &&
      key(r).permit_number === k.permit_number &&
      r.issue_day === k.issued,
    'Missing, ambiguous or conflicting permit',
  )
  check(!clean(r.unit_type) || clean(r.unit_num), 'Missing permit unit')
  const unit = clean(r.unit_num).replace(/^#\s*/, '')
  check(!clean(r.unit_num) || unit, 'Empty permit unit')
  const address = site(r.address, unit, r.zip)
  // Check the published Eastern calendar days against the original UTC timestamps.
  for (const [time, local] of [
    [r.permitissuedate, r.issue_day],
    [r.permitcompleteddate, r.close_day],
  ]) {
    if (!time && !local) continue
    const ms = Date.parse(time)
    check(
      Number.isFinite(ms) &&
        [4, 5].some((h) => new Date(ms - h * 3600000).toISOString().slice(0, 10) === local),
      'Conflicting permit timestamp',
    )
  }
  if (r.close_day) check(day(r.close_day) >= r.issue_day, 'Completion before issue')
  return { r, address }
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function evidence(name, q) {
    const matches = caps.filter((c) => c.name === name)
    const req = matches[0]?.request
    const actual = req?.multiValueQueryString
    check(
      matches.length === 1 &&
        req.method === 'GET' &&
        req.url === url &&
        actual &&
        Object.keys(q).length === Object.keys(actual).length &&
        Object.keys(q).every((k) => JSON.stringify(actual[k]) === JSON.stringify(q[k])) &&
        input.capture_documents[name],
      'Capture does not match ' + name + ' query',
    )
    const ref = 'source_http_request_' + name
    await writeJson(ref, req)
    await link('source_http_request_has_source_document', ref, input.capture_documents[name])
  }
  async function add(type, value, key = type, source = 'record') {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request_' + source)
  }

  function file(q, name) {
    return {
      name: name + '.json',
      original_url:
        url +
        '?' +
        Object.entries(q)
          .map(
            ([k, [v]]) =>
              k + '=' + encodeURIComponent(v).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)),
          )
          .join('&'),
    }
  }

  const data = JSON.parse(await readCapture('record'))
  const k = key(rows(data)[0])
  const { r, address } = permit(data, k)
  check(caps.length === 1, 'Unexpected permit captures')
  await evidence('record', query(k))
  const status =
    {
      Completed: 'Completed',
      Issued: 'Permitted',
      Cancelled: 'Cancelled',
      Revoked: 'Cancelled',
      'Stop Work': 'OnHold',
      'On Hold': 'OnHold',
    }[r.status] ?? null
  const work = clean(r.typeofwork)
  const action = {
    'NEW CONSTRUCTION': 'New',
    REPLACEMENT: 'Replacement',
    REPAIR: 'Repair',
    ALTERATION: 'Alteration',
    ALTERATIONS: 'Alteration',
    ADDITION: 'Addition',
    DEMOLITION: 'Remove',
  }[work]
  const improvement = {
    permit_number: r.permitnumber,
    permit_issue_date: r.issue_day,
    improvement_status: status,
    improvement_type: types[r.permittype],
    completion_date: status === 'Completed' ? r.close_day : null,
    contractor_type: null,
  }
  if (r.close_day) improvement.permit_close_date = r.close_day
  if (r.permitdescription === 'Commercial Building Permit')
    improvement.improvement_type = 'CommercialConstruction'
  if (/^REPLACE\b/.test(clean(r.approvedscopeofwork))) improvement.improvement_action = 'Replacement'
  else if (action) improvement.improvement_action = action
  else if (r.permittype === 'Demolition') improvement.improvement_action = 'Remove'
  await add('property_improvement', improvement)
  await add('normalized_address', address)
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  if (account(r.opa_account_num)) {
    await add('parcel', { parcel_identifier: r.opa_account_num })
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
    await add('property', {
      parcel_identifier: r.opa_account_num,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    })
    await link('property_has_property_improvement', 'property', 'property_improvement')
  }
  const name = clean(r.contractorname)
  if (
    /\b(?:LLC|CORPORATION|CORP|INC|LTD|CO|LLP|COMPANY|PLUMBING & HEATING|BUSINESS REMODELING)\.?$/.test(
      name,
    ) &&
    !unknown.test(name)
  ) {
    await add('company', { name, sunbiz_document_number: null })
    await link('property_improvement_has_contractor', 'property_improvement', 'company')
  }
  await add('file', file(query(k), 'Philadelphia L&I ' + k.permit_number))
  await link('property_improvement_has_file', 'property_improvement', 'file')
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
