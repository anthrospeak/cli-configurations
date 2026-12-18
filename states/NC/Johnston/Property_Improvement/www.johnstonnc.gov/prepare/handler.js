function day(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date)
    throw Error('Expected a calendar date')
  return date.slice(5,7) + '/' + date.slice(8) + '/' + date.slice(0,4)
}
async function post(tools, url, fields) {
  const response = await tools.http.request({
    method: 'POST', url, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: Object.entries(fields).map(([k,v]) => k + '=' + encodeURIComponent(v)).join('&'),
  })
  if (response.status !== 200) throw Error('HTTP ' + response.status)
  return response
}
const clean = (value) =>
  String(value ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
const suffixes = {
  ROAD: 'Rd',
  STREET: 'St',
  LANE: 'Ln',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  AVENUE: 'Ave',
  TERRACE: 'Ter',
  CIRCLE: 'Cir',
  HIGHWAY: 'Hwy',
  DRIVE: 'Dr',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  LOOP: 'Loop',
  WAY: 'Way',
  RUN: 'Run',
  PATH: 'Path',
  WALK: 'Walk',
  CROSSING: 'Xing',
  RIDGE: 'Rdg',
  TRACE: 'Trce',
  ALLEY: 'Aly',
  SQUARE: 'Sq',
  POINT: 'Pt',
  EXTENSION: 'Ext',
  COVE: 'Cv',
}
function address(street, city, state, zip, unit = '') {
  const line = clean(street).replace(/\./g, '')
  const secondary = /^(.+) (?:SUITE |STE |APT |UNIT |#)\s*([A-Z0-9-]+)$/.exec(line)
  if (secondary && clean(unit) && secondary[2] !== clean(unit).replace(/^#/, '')) throw Error('Ambiguous secondary address')
  const parts = (secondary ? secondary[1] : line).split(' ')
  const unitId = secondary ? secondary[2] : clean(unit).replace(/^#/, '')
  const placeholder =
    /\b(?:UNK|UNKNOWN|NONE|NULL|UNASSIGNED|UNNAMED|TBD|NA|N\/A|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|VACANT|UNDEFINED|NOT APPLICABLE|NO STREET|UNDETERMINED|NOT PROVIDED|NO NAME)\b/
  const number = parts.shift()
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes[last] || Object.values(suffixes).find((x) => x.toUpperCase() === last)
  if (
    !/^(?!0+[A-Z]?$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !parts.length ||
    typeof city !== 'string' ||
    !/^[A-Z][A-Z '.-]*$/.test(clean(city)) ||
    placeholder.test(clean(city)) ||
    placeholder.test(line) ||
    !/^[A-Z0-9 '-]+$/.test(parts.join(' ')) ||
    !/[A-Z]/.test(parts.join(' ')) || / (?:AND|OR) |\b(?:PO BOX|P O BOX)\b/.test(line) ||
    (unitId && (!/^[A-Z0-9-]+$/.test(unitId) || placeholder.test(unitId))) ||

    !/^[A-Z]{2}$/.test(state) ||

    /\b(?:UNIT|APT|STE)\b|#/.test(parts.join(' '))
  )
    throw Error('Ambiguous or incomplete address')

  return {
    country_code: 'US',
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unitId || null,
    city_name: clean(city),
    state_code: state,
    postal_code: null,
    plus_four_postal_code: null,
  }
}

const endpoint = 'https://www.johnstonnc.gov/insp/'
const cleanCell = value => value.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi,' ')
  .replace(/&amp;/gi,'&').replace(/&#39;|&apos;/gi,"'").replace(/\s+/g,' ').trim()
function tables(html) {
  if (!/Johnston County, North Carolina/i.test(html)) throw Error('Wrong inspections service')
  const permits = []
  for (const table of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const lines = [...table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row =>
      [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(col => cleanCell(col[1])))
    if (lines.length === 1 && !table[1].includes('Application (Permit) Number')) continue
    if (lines.length !== 6) throw Error('Unexpected permit table')
    const row = {}
    for (let i = 0; i < 6; i += 2) {
      if (lines[i].length !== lines[i+1].length) throw Error('Unaligned permit fields')
      lines[i].forEach((name, j) => { row[name] = lines[i+1][j] })
    }
    const id = row['Application (Permit) Number']
    if (!/^\d{4,9}$/.test(id) || !row.Date) throw Error('Missing permit number or date')
    permits.push({ id, date: row.Date, site: row['Property Address'], type: row['Type of Construction'],
      contractor: row.Contractor, area: row['Square Feet'], cost: row['Construction Cost'] })
  }
  return permits
}
function read(html, number, issued) {
  const rows = tables(html)
  if (!rows.length) throw Error('Missing permit detail')
  const row = rows[0]
  const date = new Date(row.date + ' UTC')
  if (!/^[A-Za-z]+ \d{1,2}, \d{4}$/.test(row.date) || !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0,10) !== issued || row.id !== number ||
      rows.some(r => JSON.stringify(r) !== JSON.stringify(row)))
    throw Error('Conflicting permit detail')
  const location = /^([^,]+),\s*([^,]+)$/.exec(row.site)
  if (!location || !row.type) throw Error('Missing permit property address or type')
  const site = address(location[1], location[2], 'NC', null)
  return { row, site: { ...site, county_name: 'Johnston' } }
}

export async function list({ from, to, tools, params }) {
  day(from)
  day(to)
  if (Object.keys(params || {}).length || from > to) throw Error('Only ordered issue dates are accepted')
  const rows = new Map()
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const date = new Date(t).toISOString().slice(0,10)
    const response = await post(tools, endpoint + 'permitbydateonly.cfm', {
      PermitDate: day(date), PermitSearch: 'Search for Building Permits',
    })
    const html = response.text()
    const permits = tables(html)
    if (!permits.length || !/Building Permits issued on/i.test(html)) throw Error('No verified permit list')
    for (const permit of permits) {
      if (permit.date !== day(date)) throw Error('Issue date mismatch')
      const key = permit.id
      const old = rows.get(key)
      if (old && JSON.stringify(old) !== JSON.stringify(permit)) throw Error('Conflicting permit rows')
      rows.set(key, permit)
    }
  }
  return [...rows.values()].map(p => ({ request_identifier: p.id,
    issue_date: p.date.slice(6) + '-' + p.date.slice(0,2) + '-' + p.date.slice(3,5) }))
}

export async function fetch({ input, tools, params }) {
  if (Object.keys(params || {}).length || Object.keys(input || {}).sort().join() !== 'issue_date,request_identifier' ||
      typeof input.request_identifier !== 'string' || !/^\d{4,9}$/.test(input.request_identifier))
    throw Error('Expected only a daily permit row')
  day(input.issue_date)
  const response = await post(tools, endpoint + 'permit_by_apno.cfm', { PermitNum: input.request_identifier })
  read(response.text(), input.request_identifier, input.issue_date)
  await tools.capture.save('permit-' + input.issue_date, response)
}
