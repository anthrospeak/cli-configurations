const unknown =
  /\b(?:UNKNOWN|UNK|UNKN|TBD|TBA|NULL|NONE|NA|N A|UNNAMED|NO NAME|NONAME|NO STREET|NO ADDRESS|NOT AVAILABLE|NOT ASSIGNED|VACANT|UNASSIGNED|PENDING|UNAVAILABLE|UNADDRESSED|UNDEFINED|UNDETERMINED|X+|T\.B\.D|N\.A|UNLISTED|NOT APPLICABLE|NOT KNOWN|NOT PROVIDED|UNDEVELOPED|UNASSIGN|UNADD|UNNAMED ROAD|NO SITE|UNLOCATED|ADDRESS|T B D|NOT SET|NOT FOUND|MISSING|TEST|NOT YET|PARCEL|MULTIPLE)\b/
const suffixes =
  'Rd Dr St Ln Cir Trl Ct Way Ave Ter Pl Blvd Pkwy Trce Hwy Pt Rdg Walk Cv Run Xing Mdws Pass Lndg Loop Aly Sq Ext Bnd Path Grv Byp Vw Plz Park Hls Hts Trak Wl Bch Crk Est Gln Is Lk Mnr Mill Brg Grn Vly Mdw Wls Btm Knl'.split(
    ' ',
  )
const expanded = {
  ROAD: 'Rd',
  DRIVE: 'Dr',
  STREET: 'St',
  LANE: 'Ln',
  CIRCLE: 'Cir',
  TRAIL: 'Trl',
  COURT: 'Ct',
  AVENUE: 'Ave',
  TERRACE: 'Ter',
  PLACE: 'Pl',
  BOULEVARD: 'Blvd',
  PARKWAY: 'Pkwy',
  HIGHWAY: 'Hwy',
  LANDING: 'Lndg',
  MILL: 'Ml',
}
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(line) {
  const parts = clean(line).toUpperCase().split(' ')
  const street_number = parts.shift()
  let unit_identifier = null
  if (/^(?:STE|SUITE|APT|UNIT|#)$/.test(parts.at(-2))) {
    unit_identifier = parts.pop()
    parts.pop()
    if (
      !/^[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit_identifier) ||
      /^0+$/.test(unit_identifier) ||
      unknown.test(unit_identifier)
    )
      throw Error('Invalid unit')
  }
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  let type = null
  if (!/^HWY \d+[A-Z]?$/.test(parts.join(' '))) {
    const last = parts.pop()
    type = expanded[last] || suffixes.find((s) => s.toUpperCase() === last)
    if (!type) throw Error('Unresolved street type or unit')
  }
  const street_name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(street_number) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    unknown.test(street_name) ||
    parts.some((s) => direction.test(s)) ||
    /\b(?:LOT|UNIT|BLDG|APT|STE|SUITE|TRLR|PO BOX|P O BOX|AND|OR)\b/.test(street_name)
  )
    throw Error('Invalid or ambiguous situs')
  return {
    street_number,
    street_name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier,
    route_number: /^HWY (\d+[A-Z]?)$/.exec(street_name)?.[1] ?? null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    state_code: 'GA',
    county_name: 'Newton',
    country_code: 'US',
  }
}

const root = 'https://newtondevelopment.ncboc.com/case_status/'
const grid = root + 'data/'
const clean = (s) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()
const date = (d) =>
  typeof d === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().startsWith(d)
const validNumber = (n) => typeof n === 'string' && /^[A-Z]{2,5}\d\d-\d{6}$/.test(n)
const validCase = (n) => typeof n === 'string' && /^[1-9]\d{0,8}$/.test(n)
const status = { Issued: 'Permitted', Active: 'InProgress', Closed: 'Completed' }
function query(filter) {
  return {
    sEcho: ['1'],
    iDisplayStart: ['0'],
    iDisplayLength: ['-1'],
    user_data: ['section=permits&' + filter],
  }
}
function results(data) {
  if (
    !Array.isArray(data.aaData) ||
    data.iTotalDisplayRecords !== data.aaData.length ||
    data.aaData.some((row) => !Array.isArray(row) || row.length !== 14)
  )
    throw Error('Incomplete permit grid')
  return data.aaData
}
function situs(line) {
  const m =
    /^(.+) (COVINGTON|OXFORD|CONYERS|MANSFIELD|NEWBORN|SOCIAL CIRCLE|PORTERDALE|MONTICELLO|LOGANVILLE|JACKSON|MADISON|MONROE|RUTLEDGE|STARRSVILLE), GA (3\d{4})(?:-(\d{4}))?$/.exec(
      clean(line).toUpperCase(),
    )
  if (!m) throw Error('Missing or unresolved permit location')
  return { ...street(m[1]), city_name: m[2], postal_code: m[3], plus_four_postal_code: m[4] ?? null }
}
function inspectionDate(raw) {
  const d = raw.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
  if (!date(d)) throw Error('Invalid inspection date')
  return d
}
function detail(raw, load, row) {
  const $ = load(raw)
  function field(name) {
    const cells = $('td.info_label')
      .toArray()
      .filter((el) => clean($(el).text()) === name + ' :')
    if (cells.length !== 1) throw Error('Missing or conflicting ' + name)
    return clean($(cells[0]).next('td').text())
  }
  for (const [i, name] of [
    [1, 'Map & Parcel Number'],
    [4, 'Permit Number'],
    [5, 'Location'],
    [6, 'Description Of Work'],
    [7, 'Date Of Application'],
    [9, 'Issued Date'],
    [10, 'Status'],
  ]) {
    if (field(name) !== clean(row[i])) throw Error('Conflicting permit ' + name)
  }
  if (
    !validCase(row[13]) ||
    !validNumber(row[4]) ||
    !date(row[7]) ||
    !date(row[9]) ||
    row[9] < row[7] ||
    !Object.hasOwn(status, row[10]) ||
    clean(row[0]) !== clean(row[5]) ||
    !/^[A-Z]?\d{1,5}[A-Z]?-\d{1,5}[A-Z]{0,2}$/i.test(row[1]) ||
    !row[1].split('-').every((s) => /[1-9]/.test(s)) ||
    !/^\d+(?:\.\d{2})?$/.test(row[8])
  )
    throw Error('Invalid or inconsistent issued permit')
  const address = situs(row[5])
  const work = clean(row[6]).toUpperCase()
  const kinds = [
    [/\b(?:ELECTRIC(?:AL)?|FEEDERS|WIRE WHOLE HOUSE|WIRING)\b/, 'Electrical'],
    [/\b(?:HVAC|AIR CONDITIONING|FURNACE|HEAT PUMP)\b/, 'MechanicalHVAC'],
    [/\bPLUMBING\b/, 'Plumbing'],
    [/\b(?:DEMOLITION|DEMO)\b/, 'Demolition'],
    [/\b(?:POOL|SPA)\b/, 'PoolSpaInstallation'],
    [/\b(?:RE-?ROOF|ROOFING)\b/, 'Roofing'],
    [/\bRETAINING WALL\b/, 'GeneralBuilding'],
  ].filter(([pattern]) => pattern.test(work))
  const kind =
    kinds.length === 1
      ? kinds[0][1]
      : /^RBP/.test(row[4])
        ? 'ResidentialConstruction'
        : /^CBP/.test(row[4])
          ? 'CommercialConstruction'
          : null
  const permit = {
    permit_number: row[4],
    application_received_date: row[7],
    permit_issue_date: row[9],
    fee: Number(row[8]),
    improvement_status: status[row[10]],
    improvement_type: kind,
    completion_date: null,
    contractor_type: null,
  }
  const actions = [
    [/\bNEW CONSTRUCTION\b/, 'New'],
    [/\bREPLAC(?:E|EMENT|ING)\b/, 'Replacement'],
    [/\bREPAIRS?\b/, 'Repair'],
    [/\b(?:REMODEL(?:ING)?|ALTERATION)\b/, 'Alteration'],
    [/\bADDITION\b/, 'Addition'],
    [/\b(?:DEMO|DEMOLITION)\b/, 'Remove'],
  ].filter(([pattern]) => pattern.test(work))
  if (actions.length === 1) permit.improvement_action = actions[0][1]
  const headers = $('#case_grid_dt th')
    .toArray()
    .map((e) => clean($(e).text()))
  if (
    headers.join('|') !==
    'Status|Date Called In|Inspection Date Requested|Result Type|Date Inspection Completed|Inspector Name|Cancel|Details'
  )
    throw Error('Unexpected inspection layout')
  const inspections = []
  for (const tr of $('#case_grid_dt tr').toArray()) {
    const cells = $(tr).find('td').toArray()
    if (!cells.length) continue
    const [state, , requested, result, completed, inspector] = cells.map((e) => clean($(e).text()))
    const number = /^window\.open\('\/case_status\/viewcase\/inspections\/(\d+)\/my_account'\)$/.exec(
      $(cells[7]).find('input').attr('onclick'),
    )?.[1]
    if (cells.length !== 8 || !number || inspections.some((x) => x.item.inspection_number === number))
      throw Error('Invalid inspection identifier')
    const item = { permit_number: row[4], inspection_number: number }
    const outcome = {
      Approved: 'Passed',
      Passed: 'Passed',
      Failed: 'Failed',
      Disapproved: 'Failed',
      Rejected: 'Failed',
    }[result]
    if (outcome && state !== 'Completed') throw Error('Conflicting inspection outcome')
    if (outcome) item.inspection_status = outcome
    else if (['Scheduled', 'Pending', 'Cancelled', 'In Progress'].includes(state))
      item.inspection_status = state
    if (requested) item.requested_date = inspectionDate(requested)
    if (completed) item.completed_date = inspectionDate(completed)
    const names = /^([A-Z]+) ([A-Z]+)$/i.exec(inspector)
    const title = (s) => s[0].toUpperCase() + s.slice(1).toLowerCase()
    const person =
      names && !unknown.test(inspector.toUpperCase())
        ? {
            first_name: title(names[1]),
            last_name: title(names[2]),
            middle_name: null,
            prefix_name: null,
            suffix_name: null,
            birth_date: null,
            us_citizenship_status: null,
            veteran_status: null,
          }
        : null
    inspections.push({ item, person })
  }
  return { address, parcel_identifier: row[1], permit, inspections }
}

async function search(tools, filter) {
  const r = await tools.http.request({ url: grid, multiValueQueryString: query(filter) })
  if (r.status !== 200) throw Error('Permit search HTTP ' + r.status)
  return { records: results(r.json()), response: r }
}
export async function list({ from, to, params, tools }) {
  if (!date(from) || !date(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('Use application dates only')
  const { records } = await search(tools, 'start_date=' + from + '~' + to)
  const rows = [],
    seen = new Set()
  for (const a of records) {
    if (!date(a[7]) || a[7] < from || a[7] > to) throw Error('Permit outside application date range')
    if (!Object.hasOwn(status, a[10]) || !a[9]) continue
    if (!validCase(a[13]) || !validNumber(a[4]) || !date(a[9]) || seen.has(a[4]) || seen.has(a[13]))
      throw Error('Invalid or duplicate permit')
    seen.add(a[4])
    seen.add(a[13])
    rows.push({ case_id: a[13], permit_number: a[4], application_date: a[7] })
  }
  return { rows, portal_total: records.length, listed_count: rows.length, truncated: false, gaps: [] }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(input ?? {})
      .sort()
      .join() !== 'application_date,case_id,permit_number' ||
    Object.keys(params ?? {}).length ||
    !date(input.application_date) ||
    !validCase(input.case_id) ||
    !validNumber(input.permit_number)
  )
    throw Error('Expected unchanged permit search row')
  const { records, response } = await search(tools, 'permit_no=' + input.permit_number)
  if (
    records.length !== 1 ||
    records[0][4] !== input.permit_number ||
    records[0][7] !== input.application_date ||
    records[0][13] !== input.case_id
  )
    throw Error('Missing or conflicting permit identity')
  const r = await tools.http.get(root + 'viewcase/permits/' + input.case_id + '/')
  if (r.status !== 200) throw Error('Permit detail HTTP ' + r.status)
  detail(r.text(), tools.cheerio.load, records[0])
  await tools.capture.save('permit', response)
  await tools.capture.save('case', r)
}
