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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes)
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  if (caps.length !== 1 || caps[0].name !== 'permit') throw invalidSourceRecord;
  const items = records(JSON.parse(await readCapture('permit')))
  if (items.length !== 1) throw Error('Missing or duplicate permit')
  const { site, row, a } = permit(items[0]),
    req = caps[0].request
  const expected = query(selector(row))
  const q = req.multiValueQueryString
  if (
    input.captures.request_identifier !== a.CaseNum ||
    req.url !== endpoint ||
    req.method !== 'GET' ||
    Object.keys(q).length !== 4 ||
    Object.keys(q).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(expected.multiValueQueryString[k]),
    )
  )
    throw invalidSourceRecord;
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  async function put(type, data) {
    await writeJson(type, data)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await writeJson('source_http_request', req)
  await put('normalized_address', site)
  await put('parcel', { parcel_identifier: a.PID })
  // Board approval is dated. No separate issuance or completion date is published.
  await put('property_improvement', {
    permit_number: a.CaseNum,
    improvement_type: 'SiteDevelopment',
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
  })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await put('file', {
    name: 'Lincoln County watershed permit ' + a.CaseNum,
    original_url:
      endpoint + '?where=OBJECTID%3D' + a.OBJECTID + '&outFields=%2A&returnGeometry=false&f=json',
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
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
