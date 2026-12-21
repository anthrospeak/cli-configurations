const url = 'https://maps.fayetteville-ar.gov/server/rest/services/Permits/MapServer/0/query'
const day = (ms) => new Date(ms).toISOString().slice(0, 10)
const validDate = (d) =>
  typeof d === 'string' &&
  /^20\d\d-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  day(Date.parse(d)) === d
const permit = (v) => typeof v === 'string' && /^[A-Z]{2,10}-20\d{2}-\d{4,6}$/.test(v)
const query = (where) => ({
  where: [where],
  outFields: ['*'],
  returnGeometry: ['false'],
  orderByFields: ['OBJECTID'],
  f: ['json'],
})
const byId = (id) => query("PERMITNUMBER = '" + id + "'")
const types = {
  'Residential Building Permit': 'ResidentialConstruction',
  'Commercial Building Permit': 'CommercialConstruction',
  'Electrical Permit': 'Electrical',
  'Plumbing Permit': 'Plumbing',
  'Mechanical Permit': 'MechanicalHVAC',
  'Demolition Permit': 'Demolition',
  'ROW Construction Permit': 'RightOfWayPermit',
  Grading: 'SiteDevelopment',
  'Sign Permit': null,
}
function read(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete permit response')
  const ids = new Set()
  return data.features.map(({ attributes: a }) => {
    if (
      !permit(a?.PERMITNUMBER) ||
      ids.has(a.PERMITNUMBER) ||
      !Number.isSafeInteger(a.OBJECTID) ||
      a.OBJECTID <= 0 ||
      !Number.isSafeInteger(a.ISSUEDATE) ||
      !validDate(day(a.ISSUEDATE))
    )
      throw Error('Ambiguous or invalid city permit')
    ids.add(a.PERMITNUMBER)
    return a
  })
}
const row = (a) => ({
  request_identifier: a.PERMITNUMBER,
  object_id: String(a.OBJECTID),
  issued: day(a.ISSUEDATE),
})
function single(data) {
  const records = read(data)
  if (records.length !== 1 || !Object.hasOwn(types, records[0].PM_TYPE))
    throw Error('Expected one supported city permit')
  const a = records[0]
  if (
    !/^[1-9]\d*[A-Z]?\s+[A-Z0-9]/i.test(a.FULLADD) ||
    /\b(?:UNKNOWN|UNASSIGNED|TBD|NONE|NULL|VACANT|UNNAMED|NO ADDRESS|REDACTED|UNAVAILABLE|MULTIPLE|PENDING)\b/i.test(
      a.FULLADD,
    ) ||
    /address (?:change|request)|change (?:of )?address|new address|wrong address/i.test(a.DESCRIPTION) ||
    /[?&](?:token|key|access_token|sessionid|api_key)=/i.test(a.URL)
  )
    throw Error('Missing or conflicting site or private link')
  if (a.FINALIZEDATE != null && (!Number.isSafeInteger(a.FINALIZEDATE) || a.FINALIZEDATE < a.ISSUEDATE))
    throw Error('Conflicting city dates')
  return a
}
async function request(tools, q) {
  const r = await tools.http.request({ url, method: 'GET', multiValueQueryString: q })
  if (r.status !== 200) throw Error('Fayetteville permits HTTP ' + r.status)
  return r
}
export async function list({ from, to, params, tools }) {
  if (!validDate(from) || !validDate(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('Expected issue dates only')
  const rows = [],
    seen = new Set()
  for (let d = from; d <= to; d = day(Date.parse(d) + 86400000)) {
    const next = day(Date.parse(d) + 86400000)
    const response = await request(
      tools,
      query("ISSUEDATE >= DATE '" + d + "' AND ISSUEDATE < DATE '" + next + "'"),
    )
    for (const a of read(response.json())) {
      if (!Object.hasOwn(types, a.PM_TYPE) || !a.FULLADD) continue
      const r = row(a)
      if (r.issued !== d || seen.has(r.request_identifier))
        throw Error('Wrong issue day or duplicate permit')
      seen.add(r.request_identifier)
      rows.push(r)
    }
  }
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input ?? {})
      .sort()
      .join(',') !== 'issued,object_id,request_identifier' ||
    !permit(input.request_identifier) ||
    !validDate(input.issued) ||
    typeof input.object_id !== 'string' ||
    !/^[1-9]\d*$/.test(input.object_id)
  )
    throw Error('Expected unchanged permit list row')
  const r = await request(tools, byId(input.request_identifier))
  const found = row(single(r.json()))
  if (Object.keys(found).some((k) => found[k] !== input[k])) throw Error('Permit conflicts with list')
  await tools.capture.save('permit', r)
}
