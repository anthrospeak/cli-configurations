const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function address(street, sub, city, zip) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|AV|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|BLVD|HWY|CIR|CT|COURT|PLACE|LN|LANE|LOOP|PL|PKWY|TER|TRL|WAY)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
      clean(street),
    )
  const unit = clean(sub).replace(/^(?:# ?|UNIT |APT |STE |SUITE )/, '')
  const town = clean(city),
    postal = clean(zip)
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    /^9{4,}/.test(m[1]) ||
    /\b(N|S|E|W|NE|NW|SE|SW|APT|UNIT|STE|SUITE|LOT|BLDG|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(NO ADDRESS|NO SITE|NO SITUS|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNNAMED|UNAVAILABLE|NOT AVAILABLE|INVALID|REDACTED|WITHHELD|NO NAME|TBD|NONE|NULL|N A|NA|UNK|XXX+|VACANT|MULTIPLE|PENDING)\b/.test(
      [m[3], town, unit, m[6]].join(' '),
    ) ||
    (unit && m[6] && m[6] !== unit) ||
    (unit && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    /^[-0]+$/.test(unit || m[6]) ||
    (town && !/^[A-Z][A-Z '-]+$/.test(town)) ||
    (postal && !/^98\d{3}(-?\d{4})?$/.test(postal))
  )
    throw Error('Missing, conflicting or unsupported Snohomish situs')
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      COURT: 'Ct',
      PLACE: 'Pl',
      LANE: 'Ln',
    }[m[4]] || m[4][0] + m[4].slice(1).toLowerCase()
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix,
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || m[6] || null,
    route_number: null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Snohomish',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
  }
}
const url = 'https://data.everettwa.gov/resource/3w3u-656c.json'
function date(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\dT00:00:00\.000$/.test(value) ||
    !Number.isFinite(Date.parse(value + 'Z')) ||
    new Date(value + 'Z').toISOString() !== value + 'Z'
  )
    throw Error('Invalid Everett permit date')
  return value.slice(0, 10)
}
function selector(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'issueddate,permitno' ||
    typeof row.permitno !== 'string' ||
    !/^[A-Z]{1,8}\d{4}-\d{3,6}$/.test(row.permitno)
  )
    throw Error('Expected original Everett permit number and issue timestamp')
  return date(row.issueddate)
}

function check(rows, query) {
  if (!Array.isArray(rows) || rows.length !== 1)
    throw Error('Expected one issued Everett permit')
  const r = rows[0]
  if (
    r.permitno !== query.permitno ||
    r.issueddate !== query.issueddate ||
    typeof r.siteapn !== 'string' ||
    !/^(?!0+$)\d{14}$/.test(r.siteapn)
  )
    throw Error('Missing or conflicting permit identifiers')
  const m = /^([^,]+), (EVERETT), WA, (98\d{3}(?:-\d{4})?)$/.exec(
    clean(r.siteaddress),
  )
  if (!m) throw Error('Expected a single complete Everett site')
  const site = address(m[1], null, m[2], m[3])
  const desc = clean(r.permitdesc)
  if (/\b(INVALID PERMIT|VOID|CANCELLED|UNITS|SUITES|BLDG)\b/.test(desc))
    throw Error('Ambiguous or withdrawn permit')
  for (const unit of desc.matchAll(
    /\b(?:UNIT|SUITE|APT|STE)(?:\s*#\s*|\s+)([A-Z]?\d+[A-Z0-9-]*|[A-Z])\b/g,
  ))
    if (unit[1] !== site.unit_identifier) throw Error('Conflicting unit')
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
      $select: ['permitno,issueddate'],
      $where: [
        `issueddate between '${from}T00:00:00.000' and '${to}T23:59:59.999'`,
      ],
      $order: ['issueddate,permitno'],
      $limit: ['5000'],
    },
  })
  if (res.status !== 200) throw Error('Everett date list HTTP ' + res.status)
  const rows = res.json(),
    seen = new Set()
  if (!Array.isArray(rows) || rows.length >= 5000)
    throw Error('Incomplete result, narrow issue date range')
  for (const row of rows) {
    const day = selector(row)
    if (day < from || day > to || seen.has(row.permitno))
      throw Error('Unexpected or repeated permit')
    seen.add(row.permitno)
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
      permitno: [input.permitno],
      issueddate: [input.issueddate],
    },
  })
  if (res.status !== 200) throw Error('Everett permit HTTP ' + res.status)
  check(res.json(), input)
  await tools.capture.save('permit', res)
}
