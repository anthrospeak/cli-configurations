const clean = (value) =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const parcelPattern = /^(?:\d{6}-\d|\d{4}-\d{3})-\d{3}-\d{4}$/
function validId(id) {
  if (typeof id !== 'string' || !parcelPattern.test(id) || !/[1-9]/.test(id))
    throw Error('Invalid Kitsap parcel')
  return id
}
function site(street, city, zip, sub) {
  const line = clean(street).toUpperCase(),
    town = clean(city).toUpperCase(),
    postal = clean(zip)
  const m =
    /^([1-9]\d{0,5}[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9 '.-]*?) (AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PL|PKWY|RD|ST|TER|TRL|WAY|PLZ|PATH|PASS|PT|SQ|ALY|VW|CV|WALK|RDG|HL)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:# ?|UNIT |APT |STE |SUITE |SPC )([A-Z0-9-]+))?$/.exec(
      line,
    )
  const other = clean(sub)
    .toUpperCase()
    .replace(/^(?:# ?|UNIT |APT |STE |SUITE |SPC )/, '')
  const unit = m?.[6] || other
  if (
    !m ||
    /^9{4,}$/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|APT|UNIT|SUITE|STE|SPC|PO BOX|P O BOX)\b/.test(
      m[3],
    ) ||
    /\b(?:UNKNOWN|NONE|NULL|NA|N A|UNK|TBD|UNASSIGNED|UNAVAILABLE|NO ADDRESS|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNNAMED|UNNUMBERED|NO NAME|MULTIPLE|VACANT|WITHHELD|REDACTED|INVALID|XXX+|PENDING)\b/.test(
      [m[3], unit, town].join(' '),
    ) ||
    (other && other !== unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (town && !/^[A-Z][A-Z '.-]*$/.test(town)) ||
    (postal && !/^98\d{3}(?:-?\d{4})?$/.test(postal))
  )
    throw Error('Missing or ambiguous Kitsap site')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: unit || null,
    city_name: town || null,
    state_code: 'WA',
    county_name: 'Kitsap',
    country_code: 'US',
    postal_code: postal.slice(0, 5) || null,
    plus_four_postal_code: postal.length > 5 ? postal.slice(-4) : null,
    route_number: null,
  }
}
// Kitsap DCD publishes issue timestamps as UTC calendar dates.
const url =
  'https://services6.arcgis.com/qt3UCV9x5kB4CwRA/arcgis/rest/services/Permit_Activity_DCD_Permits_view/FeatureServer/0/query'
function day(t) {
  if (!Number.isSafeInteger(t) || t % 86400000 !== 0 || t <= 0)
    throw Error('Invalid DCD date')
  return new Date(t).toISOString().slice(0, 10)
}
function selector(r) {
  if (
    !r ||
    Object.keys(r).sort().join() !== 'DateIssued,Permit_Number' ||
    typeof r.Permit_Number !== 'string' ||
    !/^\d{2}-\d{5}$/.test(r.Permit_Number)
  )
    throw Error('Expected original DCD issue row')
  return day(r.DateIssued)
}
function query(row) {
  const date = selector(row)
  return {
    where: [
      "Permit_Number = '" +
        row.Permit_Number +
        "' AND DateIssued = DATE '" +
        date +
        "'",
    ],
    outFields: ['*'],
    returnGeometry: ['false'],
    f: ['json'],
  }
}
function rows(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw Error('Incomplete DCD results, narrow the date range')
  return data.features.map((f) => f.attributes)
}
function record(data) {
  const found = rows(data)
  if (found.length !== 1) throw Error('Missing or nonunique DCD permit')
  const r = found[0],
    row = { Permit_Number: r.Permit_Number, DateIssued: r.DateIssued }
  const issued = selector(row)
  if (
    String(r.IssuedYear) !== issued.slice(0, 4) ||
    !Number.isInteger(r.ObjectId) ||
    r.ObjectId < 1
  )
    throw Error('Invalid issued permit')
  const id = validId(r.Parcel_No),
    address = site(r.Site_Address)
  for (const m of clean(r.Project_Name)
    .toUpperCase()
    .matchAll(
      /\b(?:APT|UNIT|SUITE|STE)\s*#?\s+([A-Z]?\d+[A-Z0-9-]*|[A-Z])\b/g,
    )) {
    if (m[1] !== address.unit_identifier) throw Error('Ambiguous permit unit')
  }
  if (r.NOA && !r.NOA.endsWith('/' + row.Permit_Number + '.pdf'))
    throw Error('Permit reference conflict')
  return { r, id, row, issued, address }
}
export async function list({ from, to, params, tools }) {
  const start = Date.parse(from + 'T00:00:00Z'),
    stop = Date.parse(to + 'T00:00:00Z')
  if (
    Object.keys(params || {}).length ||
    from > to ||
    day(start) !== from ||
    day(stop) !== to
  )
    throw Error('Issue dates only')
  const res = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: {
      where: [
        "DateIssued >= DATE '" +
          from +
          "' AND DateIssued < DATE '" +
          day(stop + 86400000) +
          "'",
      ],
      outFields: ['Permit_Number,DateIssued'],
      orderByFields: ['DateIssued,Permit_Number'],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  if (res.status !== 200) throw Error('DCD list HTTP ' + res.status)
  const result = rows(res.json()),
    seen = new Set()
  for (const row of result) {
    const date = selector(row)
    if (date < from || date > to || seen.has(row.Permit_Number))
      throw Error('Repeated or out of range permit')
    seen.add(row.Permit_Number)
  }
  return result
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('No permit parameters')
  const res = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: query(input),
  })
  if (res.status !== 200) throw Error('DCD fetch HTTP ' + res.status)
  const { row } = record(res.json())
  if (
    row.Permit_Number !== input.Permit_Number ||
    row.DateIssued !== input.DateIssued
  )
    throw Error('DCD record mismatch')
  await tools.capture.save('permit', res)
}
