const suffixes = {
  ALY: 'Aly',
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  BL: 'Blvd',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  CI: 'Cir',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  DR: 'Dr',
  DRIVE: 'Dr',
  HWY: 'Hwy',
  HY: 'Hwy',
  HIGHWAY: 'Hwy',
  LN: 'Ln',
  LANE: 'Ln',
  PKWY: 'Pkwy',
  PK: 'Pkwy',
  PL: 'Pl',
  PLACE: 'Pl',
  RD: 'Rd',
  ROAD: 'Rd',
  ST: 'St',
  STREET: 'St',
  TER: 'Ter',
  TR: 'Trl',
  TRL: 'Trl',
  TRAIL: 'Trl',
  WAY: 'Way',
  WY: 'Way',
  LOOP: 'Loop',
}
function site(line) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?(?: 1\/2)?) (?:(N|S|W|E|NE|SE|NW|SW) )?([A-Z0-9.' -]+?) (ALY|AV|AVE|AVENUE|BL|BLVD|BOULEVARD|CI|CIR|CIRCLE|CT|COURT|DR|DRIVE|HWY|HY|HIGHWAY|LN|LANE|PKWY|PK|PL|PLACE|RD|ROAD|ST|STREET|TER|TR|TRL|TRAIL|WAY|WY|LOOP)(?: (N|S|W|E|NE|SE|NW|SW))?(?: (?:UNIT |STE |SUITE |APT |SPC |# ?)([A-Z0-9-]+))?(,? )([A-Z][A-Z' -]*?)$/.exec(
      line,
    )
  const bad =
    /^(?:0+|X+|[-]+|N A|NA|NO CITY ASSIGNED)$|\b(?:TBD|NULL|UNKNOWN|UNK|NONE|VACANT|UNNAMED|UNASSIGNED|CONFIDENTIAL|REDACTED|WITHHELD|NO (?:SITE|ADDRESS|SITUS|STREET|CITY|LOCATION)|PENDING|TBA|NOT ASSIGNED|BOX|UNIT|APT|STE|SUITE|SPC|LOT|BLDG|SPACE)\b/
  if (
    !m ||
    /^9{5,}$/.test(m[1]) ||
    !suffixes[m[4]] ||
    !/[A-Z]/.test(m[3]) ||
    [m[3], m[6], m[8]].some((v) => v && bad.test(v)) ||
    m[3].split(' ').some((w) => suffixes[w] || /^(?:N|S|W|E|NE|SE|NW|SW)$/.test(w)) ||
    /^(?:[A-Z]|[NESW]{2}) /.test(m[8]) ||
    (m[6] && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(m[6])) ||
    /^(?:[A-Z]|[A-Z]+ (?:ST|AVE|RD|BLVD|DR|LN))$/.test(m[8])
  )
    throw Error('Missing or ambiguous Kern site or unit')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffixes[m[4]],
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    route_number: null,
    city_name: m[8],
    state_code: 'CA',
    county_name: 'Kern',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
  }
}

const origin = 'https://aca-prod.accela.com'
const exportUrl = origin + '/KERNCO/Export2CSV.ashx'
function iso(date) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date)
  if (!m) throw Error('Missing record date')
  const value = [m[3], m[1], m[2]].join('-')
  if (new Date(value).toISOString().slice(0, 10) !== value) throw Error('Invalid date')
  return value
}
function parse(text) {
  const rows = []
  let quoted = false,
    row = [],
    field = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = !quoted
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(field.trim())
      field = ''
      if (c === '\n') {
        rows.push(row)
        row = []
      }
    } else field += c
  }
  if (quoted) throw Error('Truncated permit export')
  if (field.trim() || row.length) rows.push([...row, field.trim()])
  const header = rows.shift()
  if (
    header?.join('|') !== 'Date|Record Number|Record Type|Project Name|Address|Status|Short Notes|'
  )
    throw Error('Unexpected Kern export header')
  const seen = new Set()
  const records = rows.map((fields) => {
    const [date, number, type, project, address, status, notes] = fields
    if (fields.length !== 8 || fields[7] || !number || !type || seen.has(number))
      throw Error('Incomplete or duplicate Kern permit row')
    seen.add(number)
    return { date: iso(date), number, type, project, address, status, notes }
  })
  if (!records.length || records.some((r) => r.date !== records[0].date))
    throw Error('Missing or inconsistent daily records')
  return records
}

const numberPattern = /^(?:K\d{9}|\d{4}-\d{4,6})$/
function eligible(r) {
  return (
    numberPattern.test(r.number) &&
    ['Issued', 'Finaled'].includes(r.status) &&
    /^(?:(?:City )?(?:Residential|Commercial) |Kern Sewer )/.test(r.type)
  )
}
function permitSite(r) {
  const parts = /^([^,]+), ([A-Z][A-Z '-]+) CA(?: (9\d{4})(?:-(\d{4}))?)?$/.exec(
    r.address.trim().toUpperCase().replace(/\s+/g, ' '),
  )
  if (!parts || parts[3] === '99999') throw Error('Missing Kern permit work location')
  const a = site(parts[1] + ', ' + parts[2])
  if (a.city_name !== parts[2]) throw Error('Ambiguous work location')
  a.postal_code = parts[3] || null
  a.plus_four_postal_code = parts[4] || null
  return a
}

const url = origin + '/KERNCO/Cap/CapHome.aspx?module=Building&TabName=Building'
const main = 'ctl00$PlaceHolderMain$'
const field = main + 'generalSearchForm$txtGS'
async function submit(tools, $, event, values = {}) {
  const form = {}
  $('input[name]').each((_, el) => {
    const item = $(el)
    if (!/^(button|submit|image|checkbox|radio)$/i.test(item.attr('type')))
      form[item.attr('name')] = item.val() || ''
  })
  $('select[name]').each((_, el) => {
    form[$(el).attr('name')] = $(el).val() || ''
  })
  if (!form.ACA_CS_FIELD || !form.__VIEWSTATE) throw Error('Kern form unavailable')
  Object.assign(form, values, {
    __EVENTTARGET: main + event,
    __EVENTARGUMENT: '',
  })
  const res = await tools.http.request({
    url,
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      Referer: url,
      Origin: origin,
    },
    body: Object.entries(form)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  if (res.status !== 200) throw Error('Kern form HTTP ' + res.status)
  return tools.cheerio.load(res.text())
}
async function search(tools, date, retryEmpty = true) {
  const home = await tools.http.get(url)
  if (home.status !== 200) throw Error('Kern HTTP ' + home.status)
  const day = date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4)
  const $ = await submit(tools, tools.cheerio.load(home.text()), 'btnNewSearch', {
    [field + 'StartDate']: day,
    [field + 'EndDate']: day,
    [field + 'PermitNumber']: '',
  })
  const table = $('body').text().replace(/\s+/g, ' ')
  if (table.includes('Your search returned no results. Please modify your search criteria')) {
    // Accela can intermittently report no matches for a populated day.
    // Confirm once, then disclose the missing export to list callers.
    if (retryEmpty) return search(tools, date, false)
    return { rows: [] }
  }
  const count =
    table.match(/(\d+) Record results matching your search results/i) ||
    table.match(/Showing 1-\d+ of (\d+)/)
  if (!count || !$('[id$="top4btnExport"]').length) throw Error('No confirmed Kern daily export')
  // Keep transient WebForms state out of evidence. The public download is the complete search response.
  await submit(tools, $, 'dgvPermitList$gdvPermitList$gdvPermitListtop4btnExport')
  const now = new Date()
  const res = await tools.http.request({
    url: exportUrl + '?flag=' + now.getSeconds() + now.getMinutes(),
    headers: { Referer: url },
  })
  if (res.status !== 200 || res.type !== 'text/csv') throw Error('Permit CSV unavailable')
  const rows = parse(res.text())
  if (rows.length !== Number(count[1]) || rows.some((r) => r.date !== date))
    throw Error('Wrong date or truncated Kern results')
  return { rows, res }
}
function valid(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || !valid(from) || !valid(to) || from > to)
    throw Error('Supply only inclusive record dates')

  const rows = [],
    gaps = []
  let total = 0
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const day = new Date(t).toISOString().slice(0, 10)
    const result = await search(tools, day)
    if (!result.res) gaps.push(day + ' no result twice, no export to verify')
    total += result.rows.length
    for (const r of result.rows.filter(eligible))
      rows.push({ request_identifier: r.number, record_date: r.date })
  }
  return { rows, portal_total: total, listed_count: rows.length, gaps }
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(params || {}).length ||
    Object.keys(input).sort().join() !== 'record_date,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !numberPattern.test(input.request_identifier) ||
    !valid(input.record_date)
  )
    throw Error('Expected unchanged Kern permit list row')
  const { rows, res } = await search(tools, input.record_date)
  const r = rows.find((r) => r.number === input.request_identifier)
  if (!r || !eligible(r)) throw Error('Missing permit or conflicting status')
  permitSite(r)
  await tools.capture.save('permits', res)
}
