const layer =
  'https://svr.tigardmaps.com/arcgis/rest/services/MapApplications/TigardMaps_Permitting/MapServer/1/query'
const identifier = /^[A-Z]{2,8}\d{4}-\d{3,8}$/
const day = 86400000
function valid(d) {
  return (
    typeof d === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    d >= '2007-01-01' &&
    Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0, 10) === d
  )
}
// The map returns UTC epoch milliseconds, including issue times late in the local day.
// Pacific midnight uses daylight time after the second Sunday in March through the first Sunday in November.
function midnight(t) {
  const y = new Date(t).getUTCFullYear()
  function sunday(m) {
    const first = Date.UTC(y, m, 1)
    return first + day * ((7 - new Date(first).getUTCDay()) % 7)
  }
  return t + 3600000 * (t > sunday(2) + day && t <= sunday(10) ? 7 : 8)
}
function issueDay(ms) {
  if (!Number.isSafeInteger(ms) || ms < Date.UTC(2007, 0, 1))
    throw Error('Missing or invalid issue timestamp')
  const t = Math.floor(ms / day) * day
  return new Date(ms < midnight(t) ? t - day : t).toISOString().slice(0, 10)
}
function where(date, id) {
  const t = Date.parse(date)
  const stamp = (v) =>
    "TIMESTAMP '" +
    new Date(midnight(v)).toISOString().slice(0, 19).replace('T', ' ') +
    "'"
  return (
    'ISSUE_DATE >= ' +
    stamp(t) +
    ' AND ISSUE_DATE < ' +
    stamp(t + day) +
    (id ? " AND ALTID = '" + id + "'" : '')
  )
}
function records(json) {
  if (json.error || json.exceededTransferLimit || !Array.isArray(json.features))
    throw Error('Incomplete Tigard result')
  const ids = new Set()
  return json.features.map((f) => {
    const r = f.attributes
    if (
      !r ||
      typeof r.ALTID !== 'string' ||
      !identifier.test(r.ALTID) ||
      ids.has(r.ALTID)
    )
      throw Error('Missing or duplicate permit number')
    ids.add(r.ALTID)
    return r
  })
}
function site(row) {
  const line = String(row.ADDRESS || '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/ ,/g, ',')
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:# ?|UNIT |APT |STE |SUITE )?([A-Z0-9-]+))?, ([A-Z '-]+), OR (97\d{3})(?:-(\d{4}))?$/.exec(
      line,
    )
  if (
    !m ||
    /^(?:RD|LN|CT|ST|DR|AVE|BLVD|TER|WAY|PL|CIR|PKWY|LOOP|HWY|TRL)$/.test(
      m[6],
    ) ||
    /^9{5,}$/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    !/[A-Z]/.test(m[7]) ||
    /\b(?:UNKNOWN|UNK|NA|NOT AVAILABLE|NOT APPLICABLE|NO SITUS|PENDING|INVALID|UNDETERMINED|NULL|NONE|TBD|UNASSIGNED|REDACTED|UNNAMED|NO ADDRESS|VACANT|WITHHELD|UNAVAILABLE|PO BOX|UNINCORPORATED|APT|UNIT|STE|SUITE|XXX+)\b/.test(
      [m[3], m[6], m[7]].join(' '),
    ) ||
    /^[-0]+$/.test(m[6])
  )
    throw Error('Missing or ambiguous permit address')
  const [
    ,
    street_number,
    pre,
    street_name,
    suffix,
    post,
    unit,
    city_name,
    postal_code,
    plus,
  ] = m
  return {
    street_number,
    street_name,
    street_pre_directional_text: pre || null,
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: post || null,
    unit_identifier: unit || null,
    city_name,
    state_code: 'OR',
    postal_code,
    plus_four_postal_code: plus || null,
    route_number: null,
    country_code: 'US',
    county_name: 'Washington',
  }
}
function checked(json, id, date) {
  const rows = records(json)
  const r = rows[0]
  if (
    rows.length !== 1 ||
    r.ALTID !== id ||
    r.CASE_STATUS !== 'Permit Issued' ||
    issueDay(r.ISSUE_DATE) !== date ||
    !r.CASE_TYPE
  )
    throw Error('Missing or conflicting issued permit')
  if (r.PARCELNUM && !/^\d[NS]\d[A-Z0-9]{9}$/.test(r.PARCELNUM))
    throw Error('Ambiguous permit parcel')
  site(r)
  return r
}
async function query(tools, date, id) {
  const res = await tools.http.request({
    url: layer,
    method: 'GET',
    multiValueQueryString: {
      where: [where(date, id)],
      outFields: ['*'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (res.status !== 200) throw Error('Tigard HTTP ' + res.status)
  return res
}
export async function list({ tools, params, from, to }) {
  if (
    Object.keys(params || {}).length ||
    !valid(from) ||
    !valid(to) ||
    from > to
  )
    throw Error('Supply only Pacific issue dates from 2007 onward')
  const rows = []
  for (let t = Date.parse(from); t <= Date.parse(to); t += day) {
    const d = new Date(t).toISOString().slice(0, 10)
    const response = await query(tools, d)
    for (const r of records(response.json())) {
      if (issueDay(r.ISSUE_DATE) !== d) throw Error('Out-of-range permit')
      if (r.CASE_STATUS === 'Permit Issued')
        rows.push({ request_identifier: r.ALTID, issue_date: d })
    }
  }
  if (new Set(rows.map((r) => r.request_identifier)).size !== rows.length)
    throw Error('Repeated permit across dates')
  return { rows }
}
export async function fetch({ tools, params, input }) {
  if (
    !input ||
    Object.keys(params || {}).length ||
    Object.keys(input).sort().join() !== 'issue_date,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !identifier.test(input.request_identifier) ||
    !valid(input.issue_date)
  )
    throw Error('Expected unchanged Tigard list row')
  const res = await query(tools, input.issue_date, input.request_identifier)
  checked(res.json(), input.request_identifier, input.issue_date)
  await tools.capture.save('permit', res)
}
