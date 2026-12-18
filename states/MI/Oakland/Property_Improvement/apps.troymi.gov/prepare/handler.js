const url = 'https://apps.troymi.gov/PermitsIssued/Results'
const size = 25
const numberPattern = /^P[A-Z0-9]+-\d+$/
function day(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(s) || !Number.isFinite(Date.parse(s)) ||
      new Date(s).toISOString().slice(0, 10) !== s) throw Error('Invalid issue date')
  return s
}
const next = d => new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10)
const local = d => [d.slice(5, 7), d.slice(8), d.slice(0, 4)].join('/')
function query(d, page) {
  // The server compares timestamps. A same-day end date stops at midnight.
  return {
    PageNumber: [String(page)],
    'DateIssuedWhereClause.StartDate': [local(d)],
    'DateIssuedWhereClause.EndDate': [local(next(d))],
  }
}
function issued(text) {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/.exec(text)
  if (!m) throw Error('Missing issue date')
  const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(m[1]) + 1
  return day([m[3], String(month).padStart(2, '0'), m[2].padStart(2, '0')].join('-'))
}
function parse(data, load, d, seen) {
  const html = data?.data?.table
  if (data?.success !== true || typeof html !== 'string' || !/<\/table>\s*<p id="Pagination">[\s\S]*<\/p>\s*$/.test(html))
    throw Error('Missing or incomplete Troy permit table')
  const $ = load(html)
  const cells = (row, tag) => $(row).find(tag).toArray().map(c => $(c).text().trim().replace(/\s+/g, ' '))
  const rows = $('table tr').toArray()
  if ($('table').length !== 1 || !rows.length || rows.length > size + 1 ||
      cells(rows.shift(), 'th').join('|') !== 'Permit Type|Permit Number|Date Issued|Address|Applicant|Applicant Address|Applicant City State Zip|Parcel #|Lot|Subdivision|Work Description|Value')
    throw Error('Unexpected Troy report layout')
  const records = []
  for (const row of rows) {
    const fields = cells(row, 'td')
    const [type, number, date, street, , , , parcel, , subdivision, work] = fields
    if (fields.length !== 12 || !type || !numberPattern.test(number) || seen.has(number))
      throw Error('Missing or duplicate Troy permit')
    seen.add(number)
    const stamp = issued(date)
    if (stamp === d) records.push({ type, number, date: stamp, street, parcel, subdivision, work })
    else if (stamp !== next(d)) throw Error('Permit outside query window')
  }
  return { records, count: rows.length }
}

function site(line) {
  const s = line.toUpperCase()
  const m = /^([1-9]\d*[A-Z]?) ([A-Z' -]+?)(?: (?:UNIT |SUITE |APT |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(s)
  if (!m || /\b(?:UNK|UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDEFINED|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO STREET|TBD|TBA|NULL|NONE|NA|VACANT|PENDING|UNNAMED|PLACEHOLDER|ADDRESS|SITUS|TEST|MULTIPLE|VARIOUS|REDACTED|WITHHELD|P ?O BOX)\b/.test(s) ||
      /\b(?:BLDG|LOT|UNIT|APT|STE|SUITE|FLOOR|RM|BOX)\b/.test(m[2]) || /^0+$/.test(m[3]))
    throw Error('Missing, placeholder or ambiguous Troy project address')
  const parts = m[2].split(' ')
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 1 && dir.test(parts.at(-1)) ? parts.pop() : null
  const suffix = parts.length > 1 && 'Dr Rd Ave St Blvd Ct Pl Pkwy Ln Cir Trl Way Ter Hwy'.split(' ')
    .find(t => t.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  if (!/[A-Z]/.test(parts.join(' ')) || parts.some(p => dir.test(p))) throw Error('Ambiguous Troy street')
  // Applicant city/state/ZIP belong to the applicant. Troy omits site locality and often the suffix.
  return {
    street_number: m[1], street_name: parts.join(' '), street_pre_directional_text: pre,
    street_post_directional_text: post, street_suffix_type: suffix || null, unit_identifier: m[3] || null,
    city_name: null, state_code: 'MI', county_name: 'Oakland', country_code: 'US',
    postal_code: null, plus_four_postal_code: null, route_number: null,
  }
}
function check(row) {
  if (!row) throw Error('Missing Troy permit')
  const pin = /^88-(\d{2})-(\d{2})-(\d{3})-(\d{3})$/.exec(row.parcel)
  if (!pin || /^0+$/.test(pin.slice(1).join(''))) throw Error('Missing or ambiguous Troy parcel')
  return { parcel: pin.slice(1).join(''), address: site(row.street) }
}

// Pagination links omit the last partial page. Continue through every full page.
async function report(tools, d, capture) {
  const seen = new Set()
  const rows = []
  for (let page = 1; ; page++) {
    const response = await tools.http.request({ method: 'GET', url, multiValueQueryString: query(d, page) })
    if (response.status !== 200) throw Error('Troy permit report HTTP ' + response.status)
    const { records, count } = parse(response.json(), tools.cheerio.load, d, seen)
    rows.push(...records)
    if (capture) await tools.capture.save('page' + page, response)
    if (count < size) return rows
  }
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || day(from) > day(to)) throw Error('Expected only an inclusive date range')
  const rows = []
  const seen = new Set()
  for (let d = from; d <= to; d = next(d)) {
    for (const row of await report(tools, d, false)) {
      if (seen.has(row.number)) throw Error('Conflicting issue dates')
      seen.add(row.number)
      rows.push({ request_identifier: row.number, issue_date: row.date })
    }
  }
  return rows
}

export async function fetch({ input, params, tools }) {
  if (!input || Object.keys(input).sort().join() !== 'issue_date,request_identifier' ||
      Object.keys(params ?? {}).length || typeof input.request_identifier !== 'string' ||
      !numberPattern.test(input.request_identifier)) throw Error('Use an unchanged Troy permit list row')
  const rows = await report(tools, day(input.issue_date), true)
  check(rows.find(r => r.number === input.request_identifier))
}
