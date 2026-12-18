const layer = 'https://services3.arcgis.com/dty2kHktVXHrqO8i/arcgis/rest/services/Building_Permits/FeatureServer/0/query'
const validPermit = value => typeof value === 'string' && /^[A-Z0-9][A-Z0-9-]{1,40}$/.test(value)
function date(stamp) {
  if (!Number.isSafeInteger(stamp) || stamp <= 0) throw Error('Invalid permit timestamp')
  return new Date(stamp).toISOString().slice(0,10)
}
function identifier(a) {
  if (!Number.isSafeInteger(a?.OBJECTID) || a.OBJECTID < 1 || !validPermit(a.PERMIT_ID))
    throw Error('Missing permit identity')
  return {request_identifier: String(a.OBJECTID), permit_number: a.PERMIT_ID, issued: date(a.ISSUE_DATE)}
}
function predicate(key) {
  return "OBJECTID=" + key.request_identifier + " AND PERMIT_ID='" + key.permit_number + "'" +
    " AND ISSUE_DATE >= DATE '" + key.issued + "' AND ISSUE_DATE < DATE '" +
    date(Date.parse(key.issued) + 86400000) + "'"
}
function detail(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one issued Cleveland permit')
  const a = data.features[0].attributes
  const key = identifier(a)
  const match = /^(.+?), *(CLEVELAND), *OH(?:,? *(\d{5}(?:-\d{4})?))?$/.exec(clean(a.PRIMARY_ADDRESS))
  if (!match) throw Error('Missing or ambiguous Cleveland site')
  const address = site(match[1], match[2], match[3])
  const parcel = a.PARCEL_NUMBER
  if (typeof parcel !== 'string' || !/^\d{8}[A-Z0-9]?$/.test(parcel) || /^0+$/.test(parcel) ||
      (clean(a.DW_Parcel) && a.DW_Parcel !== parcel))
    throw Error('Missing or conflicting permit parcels')
  const filed = a.FILE_DATE == null ? null : date(a.FILE_DATE)
  if (filed && filed > key.issued) throw Error('Conflicting permit dates')
  if (a.TOTAL_FEES_PAID != null && (!Number.isFinite(a.TOTAL_FEES_PAID) || a.TOTAL_FEES_PAID < 0))
    throw Error('Invalid permit fee')
  return {a, key, address, parcel, filed}
}

const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const placeholder = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX)\b/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts'.split(' ')

function site(line, city, zip) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!m || /^0+[A-Z]?$/.test(m[3]) || placeholder.test(line) || !/^[A-Z][A-Z '-]*$/.test(city) || placeholder.test(city) ||
      (zip && !/^4\d{4}(?:-\d{4})?$/.test(zip)))
    throw Error('Missing or invalid property address')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unknown suffix or unmarked unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z1-9]/.test(s) ||
      /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s)))
    throw Error('Ambiguous street')
  return {
    street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: null, city_name: city,
    postal_code: zip?.slice(0,5) || null, plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Cuyahoga', state_code: 'OH', country_code: 'US'
  }
}

const calendar = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && date(Date.parse(s)) === s
async function query(tools, where, fields, offset) {
  const response = await tools.http.request({
    url: layer, method: 'GET',
    multiValueQueryString: {
      where: [where], outFields: [fields], returnGeometry: ['false'], f: ['json'],
      orderByFields: ['OBJECTID ASC'], resultOffset: [String(offset)], resultRecordCount: ['500']
    }
  })
  if (response.status !== 200) throw Error('Cleveland permits HTTP ' + response.status)
  const data = response.json()
  if (data.error || !Array.isArray(data.features)) throw Error('Cleveland permit query failed')
  return {response, data}
}
export async function list({from, to, params, tools}) {
  if (Object.keys(params || {}).length || !calendar(from) || !calendar(to) || from > to)
    throw Error('Expected only an inclusive issue date range')
  // Published issue timestamps include time of day. Include the entire end date.
  const end = date(Date.parse(to) + 86400000)
  const filter = "ISSUE_DATE >= DATE '" + from + "' AND ISSUE_DATE < DATE '" + end + "'"
  const rows = []
  let last = 0
  for (;;) {
    const {data} = await query(tools, filter, 'OBJECTID,PERMIT_ID,ISSUE_DATE', rows.length)
    for (const {attributes} of data.features) {
      const key = identifier(attributes)
      if (key.issued < from || key.issued > to || attributes.OBJECTID <= last)
        throw Error('Out-of-range, duplicate or unordered permit')
      last = attributes.OBJECTID
      rows.push(key)
    }
    if (!data.exceededTransferLimit) break
    if (!data.features.length) throw Error('Truncated permit list')
  }
  return {rows, listed_count: rows.length}
}
export async function fetch({input, params, tools}) {
  if (!input || Object.keys(params || {}).length ||
      Object.keys(input).length !== 3 || Object.keys(input).sort().join() !== 'issued,permit_number,request_identifier' ||
      typeof input.request_identifier !== 'string' || !/^[1-9]\d{0,15}$/.test(input.request_identifier) ||
      !validPermit(input.permit_number) || !calendar(input.issued))
    throw Error('Expected an unchanged Cleveland permit listing')
  const {response, data} = await query(tools, predicate(input), '*', 0)
  const {key} = detail(data)
  if (Object.keys(key).some(k => key[k] !== input[k])) throw Error('Permit differs from listing')
  await tools.capture.save('source', response)
}
