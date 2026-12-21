const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const upper = (v) => clean(v).toUpperCase()
const unknown =
  /\b(?:TBD|TBA|UNKNOWN|UNK|UNASSIGNED|UNNAMED|NONE|NULL|N A|NA|NO ADDRESS|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO SITUS|UNAVAILABLE|UNDETERMINED|UNLISTED|EXEMPT|WITHHELD|CONFIDENTIAL|REDACTED|RESTRICTED|VACANT|MULTIPLE|PO BOX|PRIVATE|PENDING|TEST|INVALID|X{2,})\b/
function address(line, locality) {
  const city = upper(locality).match(/^([A-Z][A-Z '-]+) (33[89]\d\d|342\d\d)(?:-(\d{4}))?$/)
  const street = upper(line)
    .replace(/\./g, '')
    .match(
      /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:- )?(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/,
    )
  if (
    !city ||
    !street ||
    unknown.test(upper(line + ' ' + locality)) ||
    /\b(?:UNIT|BLDG|APT|STE|SUITE|OR|AND|N|S|E|W|NE|NW|SE|SW)\b/.test(street[3]) ||
    !/[A-Z]/.test(street[3]) ||
    /^0+$/.test(street[6] || '')
  )
    throw Error('Missing or ambiguous Charlotte property address')
  const suffix = street[4] === 'AV' ? 'AVE' : street[4]
  return {
    street_number: street[1],
    street_pre_directional_text: street[2] || null,
    street_name: street[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: street[5] || null,
    unit_identifier: street[6] || null,
    route_number: null,
    city_name: city[1],
    postal_code: city[2],
    plus_four_postal_code: city[3] || null,
    state_code: 'FL',
    county_name: 'Charlotte',
    country_code: 'US',
  }
}
const url =
  'https://agis3.charlottecountyfl.gov/arcgis/rest/services/Internal/CCGIS_ComDev_Internal/MapServer/159/query'
function filter(id) {
  if (typeof id !== 'string' || !/^20\d{9}$/.test(id))
    throw Error('Expected a county building permit number')
  return "RECORD_ID='" + id + "'"
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete county permit response, narrow the date range')
  return data.features.map((f) => f.attributes)
}
function issued(r) {
  return (
    r.AGENCY_ID === 'BOCC' &&
    /^(Residential|Commercial) /.test(r.RECORD_TYPE) &&
    ['Permit Issued', 'Permit Issued - In Review', 'C of O Issued', 'Closed'].includes(
      r.RECORD_STATUS,
    )
  )
}
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms < Date.UTC(2000, 0, 1))
    throw Error('Missing or invalid permit date')
  return new Date(ms).toISOString().slice(0, 10)
}
function permit(data, id) {
  const records = rows(data)
  if (records.length !== 1 || records[0].RECORD_ID !== id || !issued(records[0]))
    throw Error('Missing, duplicate or conflicting issued permit')
  const r = records[0]
  const site = address(r.STANDARD, clean(r.POSTOFFICE) + ' ' + clean(r.ZIPCODE))
  const street = [r.PREDIR, r.NAME, r.TYPE, r.SUFDIR].map(upper).filter(Boolean).join(' ')
  const unit = upper(r.UNIT)
  if (
    !Number.isSafeInteger(r.NUMBER) ||
    String(r.NUMBER) !== site.street_number ||
    upper(r.STREET) !== street ||
    upper(r.NAME) !== site.street_name ||
    upper(r.PREDIR) !== (site.street_pre_directional_text || '') ||
    upper(r.SUFDIR) !== (site.street_post_directional_text || '') ||
    upper(r.TYPE).replace(/^AV$/, 'AVE') !== upper(site.street_suffix_type) ||
    unit !== (site.unit_identifier || '') ||
    clean(r.BUILDING) ||
    clean(r.PRETYPE) ||
    clean(r.HIGHWAY) ||
    (clean(r.ADDR_FULL_LINE_) && upper(r.ADDR_FULL_LINE_) !== upper(r.STANDARD))
  )
    throw Error('Ambiguous permit location or unit')
  const account = clean(r.ACCOUNT)
  if (account && (typeof r.ACCOUNT !== 'string' || !/^(?!0+$)\d{12}$/.test(account)))
    throw Error('Invalid permit account')
  const opened = day(r.DATE_OPENED)
  const statusDate = r.DATE_STATUS == null ? undefined : day(r.DATE_STATUS)
  if (statusDate && statusDate < opened) throw Error('Inconsistent permit dates')
  return { r, site, account, opened, statusDate }
}
function endDate(from, to, params) {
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
    throw Error('Expected calendar dates only')
  return new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
}
async function query(tools, where, fields) {
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (response.status !== 200) throw Error('Permit HTTP ' + response.status)
  return response
}
export async function list({ from, to, params, tools }) {
  const end = endDate(from, to, params)
  const where = "DATE_OPENED >= DATE '" + from + "' AND DATE_OPENED < DATE '" + end + "'"
  const response = await query(
    tools,
    where,
    'RECORD_ID,AGENCY_ID,DATE_OPENED,RECORD_TYPE,RECORD_STATUS',
  )
  const seen = new Set(),
    output = []
  for (const r of rows(response.json())) {
    if (!issued(r)) continue
    const id = r.RECORD_ID,
      opened = day(r.DATE_OPENED)
    filter(id)
    if (opened < from || opened > to || seen.has(id)) throw Error('Ambiguous permit list')
    seen.add(id)
    output.push({ request_identifier: id, opened })
  }
  return output
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(input || {})
      .sort()
      .join() !== 'opened,request_identifier'
  )
    throw Error('Expected only a listed permit row')
  const { request_identifier: id, opened } = input
  endDate(opened, opened, params)
  const response = await query(tools, filter(id), '*')
  if (permit(response.json(), id).opened !== opened)
    throw Error('Permit date differs from listed record')
  await tools.capture.save('permit', response)
}
