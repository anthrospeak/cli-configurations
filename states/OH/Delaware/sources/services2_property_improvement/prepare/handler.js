const valid = id => typeof id === 'string' && /^(?!0{14}|888888|999999)\d{14}$/.test(id)
const clean = v => String(v ?? '').toUpperCase().trim().replace(/\s+/g, ' ')
const bad = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|UNDEVELOPED|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|P O BOX|REDACTED|WITHHELD|PLACEHOLDER|MISSING|NO STREET|UNNUMBERED)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts'.split(' ')

function site(line, city = null, zip = null) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (!m || bad.test(line) || /^0+[A-Z]?$/.test(m[3]) ||
      (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || bad.test(city))) ||
      (zip !== null && !/^43\d{3}(?:-\d{4})?$/.test(zip)))
    throw Error('Invalid Delaware County property address')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const route = /^(STATE ROUTE|US HIGHWAY|COUNTY ROAD) ([1-9]\d*[A-Z]?)$/.exec(parts.join(' '))
  const suffix = route ? null : suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!route && !suffix) throw Error('Unrecognized street suffix or unit')
  parts.pop()
  const pre = direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z1-9]/.test(s) ||
      /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s))) throw Error('Ambiguous property address')
  return {street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: route?.[2] || null,
    city_name: city, postal_code: zip?.slice(0,5) || null, plus_four_postal_code: zip?.slice(6) || null,
    state_code: 'OH', county_name: 'Delaware', country_code: 'US'}
}

// Delaware County, Ohio. This rolling service publishes issue dates as text.
const layer = 'https://services2.arcgis.com/ziXVKVy3BiopMCCU/arcgis/rest/services/Building_Permits_from_August_2025_to_July_2026/FeatureServer/0/query'
const calendar = d => typeof d === 'string' && /^20\d\d-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10) === d
function printed(day) {
  const [y,m,d] = day.split('-')
  return Number(m) + '/' + Number(d) + '/' + y + ' 12:00:00 AM'
}
function validKey(key) {
  return key && Object.keys(key).sort().join() === 'issued,permit_number,request_identifier' &&
    typeof key.request_identifier === 'string' && /^[1-9]\d{0,9}$/.test(key.request_identifier) &&
    typeof key.permit_number === 'string' && /^[A-Z]+20\d\d-\d+$/.test(key.permit_number) &&
    calendar(key.issued)
}
function identify(a) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(20\d\d) 12:00:00 AM$/.exec(a.ISSUED)
  if (!m || !Number.isSafeInteger(a.OBJECTID)) throw Error('Missing permit identity')
  const issued = [m[3],m[1].padStart(2,'0'),m[2].padStart(2,'0')].join('-')
  const key = {request_identifier:String(a.OBJECTID), permit_number:a.PERMIT_NO, issued}
  if (!validKey(key) || printed(issued) !== a.ISSUED) throw Error('Invalid permit identity')
  return key
}
function query(key) {
  const where = 'OBJECTID=' + key.request_identifier + " AND PERMIT_NO='" + key.permit_number +
    "' AND ISSUED='" + printed(key.issued) + "'"
  return {where:[where], outFields:['*'], returnGeometry:['false'], f:['json']}
}
function parse(data) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one issued building permit')
  const a = data.features[0].attributes
  const key = identify(a)
  const id = a.SITE_APN
  const address = site(clean(a.SITE_ADDR))
  // Unit is a count of dwellings. Require one single-family permit and
  // independently verify the house number. Township is not a postal city.
  if (!valid(id) || clean(a.Num) !== address.street_number ||
      clean(a.TYPE) !== 'SINGLE FAMILY' || a.Unit !== 1 ||
      clean(a.PERMIT_TYP) !== 'RES BUILDING' || clean(a.PERMIT_SUB) !== 'NEW 1 2 3 FAMILY' ||
      !/^RESB/.test(key.permit_number)) throw Error('Conflicting or unsupported permit detail')
  return {a, id, key, address}
}

async function request(tools, multiValueQueryString) {
  const response = await tools.http.request({method:'GET',url:layer,multiValueQueryString})
  if (response.status !== 200) throw Error('Permit HTTP ' + response.status)
  const data = response.json()
  if (data.error || !Array.isArray(data.features)) throw Error('Building permit query failed')
  return {response,data}
}

export async function list({from, to, params, tools}) {
  if (Object.keys(params || {}).length || !calendar(from) || !calendar(to) || from > to)
    throw Error('Expected only inclusive dates')
  const rows = [], seen = new Set()
  let cursor = Date.parse(from)
  while (cursor <= Date.parse(to)) {
    const dates = []
    while (cursor <= Date.parse(to) && dates.length < 28) {
      dates.push("'" + printed(new Date(cursor).toISOString().slice(0,10)) + "'")
      cursor += 86400000
    }
    let last = 0, offset = 0
    for (;;) {
      const {data} = await request(tools, {where:['ISSUED IN (' + dates.join(',') + ')'],
        outFields:['OBJECTID,PERMIT_NO,ISSUED'], returnGeometry:['false'], f:['json'],
        resultOffset:[String(offset)], resultRecordCount:['500'], orderByFields:['OBJECTID ASC']})
      for (const {attributes:a} of data.features) {
        const key = identify(a)
        if (!dates.includes("'" + a.ISSUED + "'") || a.OBJECTID <= last || seen.has(a.OBJECTID))
          throw Error('Out-of-range or duplicate permit')
        seen.add(a.OBJECTID)
        last = a.OBJECTID
        rows.push(key)
      }
      if (!data.exceededTransferLimit) break
      if (!data.features.length) throw Error('Truncated permit list')
      offset += data.features.length
    }
  }
  return {rows, listed_count:rows.length}
}

export async function fetch({input, params, tools}) {
  if (Object.keys(params || {}).length || !validKey(input)) throw Error('Use the unchanged permit list row')
  const {response,data} = await request(tools, query(input))
  const {key} = parse(data)
  if (Object.keys(key).some(k => key[k] !== input[k])) throw Error('Permit differs from listing')
  await tools.capture.save('source',response)
}
