const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(line, extra, city, postal, state = 'FL') {
  const road = upper(line).match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) (\d+[A-Z]?)$/,
  )
  const m =
    road ||
    upper(line)
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|PARK|RDG|HTS|CRES|VW|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN|BLDG|APT|UNIT|SUITE|STE)$/.test(m[6] || unit || '') ||
    /\b(?:BLK|BLOCK|OFF|OR|AND|UNDEFINED|NO ADDRESS|PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal)) ||
    (clean(extra) && !unit)
  )
    throw Error('Missing or ambiguous Florida site')
  if (m[6] && unit && m[6] !== unit) throw Error('Contradictory units')
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: road ? road[5] : null,
    city_name: upper(city),
    postal_code: clean(postal),
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}

const url =
  'https://maps.cityofpensacola.com/arcgis/rest/services/MGO_Permits/MGO_Permits/MapServer/0/query'
function filter(id) {
  if (typeof id !== 'string' || !/^[1-9]\d{0,9}$/.test(id))
    throw Error('Expected a Pensacola permit ID')
  return 'PermitID=' + id
}
function rows(j) {
  if (j.error || j.exceededTransferLimit || !Array.isArray(j.features))
    throw Error('Incomplete permit results. Narrow the dates.')
  return j.features.map((f) => f.attributes)
}
function day(ms) {
  if (
    !Number.isSafeInteger(ms) ||
    ms < Date.UTC(2019, 10, 1) ||
    ms >= Date.UTC(2100, 0, 1) ||
    ms % 86400000
  )
    throw Error('Invalid permit date')
  return new Date(ms).toISOString().slice(0, 10)
}
function selection(r) {
  if (!Number.isSafeInteger(r.PermitID) || !/^\d{2}-\d{2}-\d+$/.test(r.ProjectNumber))
    throw Error('Missing permit identifiers')
  const id = String(r.PermitID)
  filter(id)
  return { request_identifier: id, number: r.ProjectNumber, issued: day(r.DateIssued) }
}
function issued(r) {
  return r.Status === 'Issued' || r.Status === 'Closed'
}
function permit(data, id) {
  const records = rows(data)
  if (
    records.length !== 1 ||
    !issued(records[0]) ||
    selection(records[0]).request_identifier !== id
  )
    throw Error('Missing or ambiguous issued permit')
  const r = records[0],
    unit = upper(r.UnitApt)
  if (
    r.Verified !== 1 ||
    upper(r.State) !== 'FL' ||
    !/^325\d{2}$/.test(clean(r.Zip)) ||
    !clean(r.WorkType) ||
    /^(TEST|VOID|DUPLICATE)\b/.test(upper(r.Description))
  )
    throw Error('Unverified Pensacola permit')
  const extra = unit && !/^(?:APT |UNIT |STE |SUITE |#)/.test(unit) ? 'UNIT ' + unit : unit
  const site = { ...address(r.Address, extra, r.City, r.Zip), county_name: 'Escambia' }
  const described = upper(r.Description).match(
    /^(?:UNIT|SUITE|STE|APT) #?([A-Z0-9-]+)\s*[:,-]/,
  )?.[1]
  if (described && described !== site.unit_identifier) throw Error('Conflicting project unit')
  const close = r.DateClosed == null ? undefined : day(r.DateClosed)
  if (close && (r.DateClosed < r.DateIssued || r.Status !== 'Closed'))
    throw Error('Conflicting close date')
  return { r, site, close }
}

async function query(tools, where, fields) {
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Permit service HTTP ' + response.status)
  return response
}
export async function list({ from, to, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    from > to ||
    ![from, to].every(
      (d) =>
        typeof d === 'string' &&
        /^20\d\d-\d\d-\d\d$/.test(d) &&
        new Date(d).toISOString().slice(0, 10) === d,
    )
  )
    throw Error('Expected issue dates only')
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  const where = "DateIssued >= DATE '" + from + "' AND DateIssued < DATE '" + end + "'"
  const response = await query(tools, where, 'PermitID,ProjectNumber,DateIssued,Status')
  const seen = new Set(),
    result = []
  for (const r of rows(response.json())) {
    if (!issued(r)) continue
    const row = selection(r)
    if (row.issued < from || row.issued > to || seen.has(row.request_identifier))
      throw Error('Conflicting permit list')
    seen.add(row.request_identifier)
    result.push(row)
  }
  return result.sort((a, b) => Number(a.request_identifier) - Number(b.request_identifier))
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join() !== 'issued,number,request_identifier' ||
    typeof input.number !== 'string' ||
    !/^\d{2}-\d{2}-\d+$/.test(input.number) ||
    typeof input.issued !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(input.issued)
  )
    throw Error('Expected unchanged permit list row')
  const id = input.request_identifier,
    response = await query(tools, filter(id), '*')
  const { r } = permit(response.json(), id)
  if (r.ProjectNumber !== input.number || day(r.DateIssued) !== input.issued)
    throw Error('Changed permit or issue date')
  await tools.capture.save('permit', response)
}
