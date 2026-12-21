const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
function address(raw) {
  const line = clean(raw)
  if (
    typeof raw !== 'string' ||
    /\b(?:UNKNOWN|UNK|NULL|NONE|NA|TBD|UNASSIGNED|UNNAMED|NOT ASSIGNED|NO ADDRESS|NO NAME|MULTIPLE|VACANT|UNDEFINED|NOT AVAILABLE|NO SITUS|PO BOX|P O BOX|AND|OR)\b/.test(
      line,
    )
  )
    throw Error('Missing or ambiguous situs')
  const unit = / (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift(),
    dir = /^(N|S|W|E|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    last === 'TR'
      ? 'Trl'
      : 'St Rd Ave Dr Ln Cir Ct Blvd Trl Hwy Way Pl Ter Path Loop Pkwy Ext Run Aly Cv Pt Bnd Sq'
          .split(' ')
          .find((s) => s.toUpperCase() === last)
  const name = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|SUITE|STE|BOX)\b/.test(name) ||
    /^(?:0+|-+)$/.test(unit?.[1])
  )
    throw Error('Invalid street, number or unit')
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Lincoln',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
const endpoint =
  'https://services8.arcgis.com/TaX0xkzgvxdv4n56/arcgis/rest/services/Watershed_Permit_Cases/FeatureServer/0/query'
const approved = "CaseDecision = 'Approved' AND Status = 'Active'"
function date(day) {
  if (
    typeof day !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(day) ||
    day <= '1900-01-01' ||
    new Date(day).toISOString().slice(0, 10) !== day
  )
    throw Error('Expected decision date')
  return day
}
const identity = (a) => ({
  request_identifier: a.CaseNum,
  OBJECTID: a.OBJECTID,
  DecisionDate: a.DecisionDate,
})
function selector(row) {
  if (
    Object.keys(row || {})
      .sort()
      .join() !== 'DecisionDate,OBJECTID,request_identifier' ||
    !Number.isSafeInteger(row.OBJECTID) ||
    row.OBJECTID <= 0 ||
    !Number.isSafeInteger(row.DecisionDate) ||
    row.DecisionDate <= 0 ||
    typeof row.request_identifier !== 'string' ||
    !/^WS[CS]UP #\d+[A-Z]?$/.test(row.request_identifier)
  )
    throw Error('Expected unchanged watershed case row')
  return (
    approved +
    ' AND OBJECTID = ' +
    row.OBJECTID +
    " AND CaseNum = '" +
    row.request_identifier +
    "' AND DecisionDate = TIMESTAMP '" +
    new Date(row.DecisionDate).toISOString().slice(0, 19).replace('T', ' ') +
    "'"
  )
}
function permit(a) {
  if (
    !a ||
    a.CaseDecision !== 'Approved' ||
    a.Status !== 'Active' ||
    !['WSCUP', 'WSSUP'].includes(a.CaseType) ||
    !a.CaseNum.startsWith(a.CaseType + ' #') ||
    typeof a.PID !== 'string' ||
    !/^(?!0+$)\d{5,6}$/.test(a.PID)
  )
    throw Error('Not an active single-parcel permit')
  return { site: address(a.Location), row: identity(a), a }
}
function query(filter) {
  return {
    url: endpoint,
    method: 'GET',
    multiValueQueryString: { where: [filter], outFields: ['*'], returnGeometry: ['false'], f: ['json'] },
  }
}
function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Invalid or incomplete permit response')
  return data.features.map((f) => f.attributes)
}
async function request(tools, filter) {
  const response = await tools.http.request(query(filter))
  if (response.status !== 200) throw Error('Permit HTTP ' + response.status)
  return { response, items: records(response.json()) }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || date(from) > date(to)) throw Error('Decision dates only')
  const end = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  const { items } = await request(
    tools,
    approved + " AND DecisionDate >= DATE '" + from + "' AND DecisionDate < DATE '" + end + "'",
  )
  const result = [],
    seen = new Set()
  for (const a of items) {
    const day = new Date(a.DecisionDate).toISOString().slice(0, 10)
    if (day < from || day > to || seen.has(a.CaseNum)) throw Error('Date or case number conflict')
    seen.add(a.CaseNum)
    // Exclude cases without one unambiguous numbered site and one historical PID.
    let row
    try {
      row = permit(a).row
    } catch {
      continue
    }
    selector(row)
    result.push(row)
  }
  return result
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('No additional selectors')
  const filter = selector(input)
  const { items, response } = await request(tools, filter)
  if (
    items.length !== 1 ||
    selector(permit(items[0]).row) !== filter ||
    items[0].DecisionDate !== input.DecisionDate
  )
    throw Error('Permit identity changed')
  await tools.capture.save('permit', response)
}
