const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
function address(street, zip, city) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street).toUpperCase(),
    )
  const z = /^(98\d{3})(?:-(\d{4}))?$/.exec(zip)
  if (
    !m ||
    !z ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /^[-0]+$/.test(m[6]) ||
    /\b(UNKNOWN|NO ADDRESS|NO SITUS|UNASSIGNED|UNAVAILABLE|NOT ASSIGNED|UNNAMED|UNDETERMINED|REDACTED|WITHHELD|UNNUMBERED|NO NAME|INVALID|NOT AVAILABLE|TBD|PENDING|NONE|NULL|N A|NA|UNK|XXX+|VACANT|APT|STE|SUITE|UNIT|PO BOX|P O BOX)\b/.test(
      [m[3], m[6]].join(' '),
    ) ||
    /\b(N|S|E|W|NE|NW|SE|SW)\b/.test(m[3])
  )
    throw Error('Missing, ambiguous or unsupported King County situs')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: city,
    state_code: 'WA',
    county_name: 'King',
    country_code: 'US',
    postal_code: z[1],
    plus_four_postal_code: z[2] || null,
    route_number: null,
  }
}
const url = 'https://data.seattle.gov/resource/76t5-zqzr.json'
function date(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT00:00:00\.000$/.test(value) ||
    !Number.isFinite(Date.parse(value + 'Z')) ||
    new Date(value + 'Z').toISOString() !== value + 'Z'
  )
    throw Error('Invalid Seattle permit date')
  return value.slice(0, 10)
}
function selector(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'issueddate,permitnum' ||
    typeof row.permitnum !== 'string' ||
    !/^\d{5,10}(?:-[A-Z0-9]{1,6})?$/.test(row.permitnum)
  )
    throw Error('Expected original Seattle permit number and issue timestamp')
  return date(row.issueddate)
}
function check(rows, query) {
  if (!Array.isArray(rows) || rows.length !== 1)
    throw Error('Missing or non-unique Seattle record')
  const r = rows[0]
  if (
    r.permitnum !== query.permitnum ||
    r.issueddate !== query.issueddate ||
    clean(r.originalstate).toUpperCase() !== 'WA' ||
    clean(r.originalcity).toUpperCase() !== 'SEATTLE' ||
    (r.link?.url && r.link.url.split('altId=').pop() !== r.permitnum)
  )
    throw Error('Conflicting permit, issue date or site')
  const site = address(
    r.originaladdress1,
    clean(r.originalzip),
    clean(r.originalcity).toUpperCase(),
  )
  const units = [
    ...clean(r.description)
      .toUpperCase()
      .matchAll(
        /\b(?:UNIT|SUITE|APT|STE)(?:\s*#\s*|\s+)([A-Z]?\d+[A-Z0-9-]*|[A-Z])\b/g,
      ),
  ]
  if (units.some((m) => m[1] !== site.unit_identifier))
    throw Error('Ambiguous unit in work description')
  return { r, site }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || from > to) throw Error('Dates only')
  date(from + 'T00:00:00.000')
  date(to + 'T00:00:00.000')
  const res = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      $select: ['permitnum,issueddate'],
      $where: [
        `issueddate between '${from}T00:00:00.000' and '${to}T23:59:59.999'`,
      ],
      $order: ['issueddate,permitnum'],
      $limit: ['5000'],
    },
  })
  if (res.status !== 200) throw Error('Seattle date list HTTP ' + res.status)
  const rows = res.json(),
    seen = new Set()
  if (!Array.isArray(rows) || rows.length >= 5000)
    throw Error('Incomplete result, narrow issue date range')
  for (const row of rows) {
    const day = selector(row)
    if (day < from || day > to || seen.has(row.permitnum))
      throw Error('Unexpected or repeated permit')
    seen.add(row.permitnum)
  }
  return rows
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('Unexpected parameters')
  selector(input)
  const res = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      permitnum: [input.permitnum],
      issueddate: [input.issueddate],
    },
  })
  if (res.status !== 200) throw Error('Seattle permit HTTP ' + res.status)
  check(res.json(), input)
  await tools.capture.save('permit', res)
}
