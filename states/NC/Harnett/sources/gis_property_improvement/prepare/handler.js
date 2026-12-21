const pinPattern = /^(?!0000-00-0000\.000$)\d{4}-\d{2}-\d{4}\.\d{3}$/
const clean = (v) =>
  String(v ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
function check(ok, message) {
  if (!ok) throw Error(message)
}
function valid(id) {
  return typeof id === 'string' && pinPattern.test(id)
}
const bad =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NOT ASSIGNED|NONE|NULL|UNDEFINED|TBD|N\/A|NA|VACANT|NO ADDRESS|NO NAME|NO SITUS|NOT AVAILABLE|PO BOX|P O BOX|MULTIPLE|AND|OR|UNDETERMINED|UNK)\b/
const dir = /^(N|S|E|W|NE|NW|SE|SW)$/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak Pnes Bch Ml Hls Fld Cmn Cor Crst Frd Holw'.split(
    ' ',
  )
function address(number, pre, name, type, post, unit, city, zip, full) {
  const suffix = suffixes.find((s) => s.toUpperCase() === type)
  const road = [number, pre, name, type, post].filter(Boolean).join(' ')
  const line = clean(full).replace(/, /g, ' ')
  check(
    /^[1-9]\d*[A-Z]?$/.test(number) &&
      (!pre || dir.test(pre)) &&
      (!post || dir.test(post)) &&
      /^[A-Z0-9][A-Z0-9 '-]*$/.test(name) &&
      !bad.test(line) &&
      !bad.test(road) &&
      !bad.test(unit) &&
      !bad.test(city) &&
      !/\b(?:APT|STE|UNIT|LOT|BLDG|SUITE|BOX)\b/.test(name) &&
      ((suffix && !/\b\d+\b/.test(name)) || (!type && /^(US|NC) (?:HWY )?\d+[A-Z]?$/.test(name))) &&
      (!unit || /^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) &&
      /^[A-Z][A-Z '-]+$/.test(city) &&
      !dir.test(city) &&
      (!zip || /^(?!00000|99999)\d{5}$/.test(zip)),
    'Ambiguous situs',
  )
  const tail = [city, zip ? 'NC' : '', zip].filter(Boolean).join(' ')
  const units = unit
    ? [
        unit,
        '#' + unit,
        '# ' + unit,
        ...['APT', 'UNIT', 'STE', 'SUITE', 'LOT'].map((t) => t + ' ' + unit),
      ]
    : ['']
  check(
    units.some((u) => [road, u, tail].filter(Boolean).join(' ') === line),
    'Full situs conflicts with address components',
  )
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Harnett',
    street_number: number,
    street_pre_directional_text: pre || null,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post || null,
    route_number: null,
    unit_identifier: unit || null,
    city_name: city,
    postal_code: zip || null,
    plus_four_postal_code: null,
  }
}
const endpoint = 'https://gis.harnett.org/arcgis/rest/services/Planning/Permits/MapServer/0/query'
function date(ms) {
  check(
    Number.isSafeInteger(ms) && ms > Date.UTC(1900, 0, 1) && ms !== 0 && ms < Date.UTC(2100, 0, 1),
    'Invalid permit date',
  )
  return new Date(ms).toISOString().slice(0, 10)
}
function day(text) {
  check(
    typeof text === 'string' && /^\d{4}-\d\d-\d\d$/.test(text) && date(Date.parse(text)) === text,
    'Expected ISO date',
  )
  return text
}
function records(data) {
  check(
    !data.error && !data.exceededTransferLimit && Array.isArray(data.features),
    'Incomplete permit response',
  )
  return data.features.map((x) => x.attributes)
}
function filter(row) {
  check(
    typeof row.request_identifier === 'string' &&
      /^[A-Z0-9]+-[A-Z0-9-]+$/.test(row.request_identifier) &&
      typeof row.record_id === 'string' &&
      /^[A-Za-z0-9_:-]+$/.test(row.record_id),
    'Invalid permit selector',
  )
  day(row.issue_date)
  return "PERMIT_NO='" + row.request_identifier + "'"
}
function identity(a) {
  const item = {
    request_identifier: a.PERMIT_NO,
    record_id: a.RECORDID,
    issue_date: date(a.Issued_Date),
  }
  filter(item)
  return item
}
function detail(data, row) {
  const results = records(data)
  check(results.length === 1, 'Missing or duplicate permit')
  const a = results[0],
    item = identity(a)
  check(
    Object.keys(item).every((k) => item[k] === row[k]) &&
      valid(a.PIN) &&
      a.County === 'Harnett' &&
      a.Country === 'US' &&
      a.State === 'NC' &&
      a.SITE_GEOTYPE === 'ADDRESS' &&
      String(a.AddressID) === a.SITE_ALTERNATE_ID &&
      a.AddressID > 0 &&
      clean(a.RoadName) === clean(a.Road) &&
      (!clean(a.Unit_Type) || clean(a.Unit)),
    'Conflicting permit or location',
  )
  const site = address(
    ...[
      a.AddressNumber,
      a.RoadPrefixDirection,
      [a.RoadPrefixType, a.RoadName].filter(Boolean).join(' '),
      a.RoadSuffixType,
      a.RoadSuffixDirection,
      a.Unit,
      a.City,
      a.ZIP,
      a.FullAddress,
    ].map(clean),
  )
  const applied = a.Applied_Date == null ? null : date(a.Applied_Date),
    closed = a.Finaled_Date == null ? null : date(a.Finaled_Date)
  check(
    (!applied || applied <= item.issue_date) && (!closed || closed >= item.issue_date),
    'Inconsistent permit chronology',
  )
  return { a, site, applied, closed }
}
async function query(tools, where, fields) {
  const res = await tools.http.request({
    url: endpoint,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
    },
  })
  check(res.status === 200, 'Permit HTTP ' + res.status)
  return res
}
export async function list({ from, to, params, tools }) {
  check(!Object.keys(params || {}).length && day(from) <= day(to), 'Expected issue dates only')
  const found = [],
    seen = new Set()
  for (let start = from; start <= to; ) {
    const end = date(Date.parse(start) + 86400000)
    const res = await query(
      tools,
      "Issued_Date >= DATE '" + start + "' AND Issued_Date < DATE '" + end + "'",
      'PERMIT_NO,RECORDID,Issued_Date',
    )
    for (const a of records(res.json())) {
      const row = identity(a)
      check(row.issue_date === start && !seen.has(row.request_identifier), 'Ambiguous issue date list')
      seen.add(row.request_identifier)
      found.push(row)
    }
    start = end
  }
  return found
}
export async function fetch({ input, params, tools }) {
  check(
    !Object.keys(params || {}).length &&
      Object.keys(input || {})
        .sort()
        .join() === 'issue_date,record_id,request_identifier',
    'Expected unchanged issue list row',
  )
  const response = await query(tools, filter(input), '*')
  detail(response.json(), input)
  await tools.capture.save('permit-' + input.issue_date, response)
}
