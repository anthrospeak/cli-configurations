const origin = 'https://aca-prod.accela.com'
const exportUrl = origin + '/CABARRUS/Export2CSV.ashx'
function iso(date) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date)
  if (!m) throw Error('Missing record date')
  const value = [m[3], m[1], m[2]].join('-')
  if (new Date(value).toISOString().slice(0, 10) !== value)
    throw Error('Invalid date')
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
    header?.join('|') !==
    'Date|Permits Number|Permits Type|Application Name|Address|Status|Short Notes|'
  )
    throw Error('Unexpected Cabarrus export header')
  const seen = new Set()
  const records = rows.map((fields) => {
    const [date, number, type, project, address, status, notes] = fields
    if (
      fields.length !== 8 ||
      fields[7] ||
      !number ||
      !type ||
      !status ||
      seen.has(number)
    )
      throw Error('Incomplete or duplicate Cabarrus permit row')
    seen.add(number)
    return { date: iso(date), number, type, project, address, status, notes }
  })
  if (!records.length || records.some((r) => r.date !== records[0].date))
    throw Error('Missing or inconsistent daily records')
  return records
}

const numberPattern = /^(?:HE|EL|PL|BU)\d{4}-\d{5}$/
function kind(row) {
  const type = row.type.replace(/^-Permits\/Trade\/(\w+)\/na$/, '$1')
  const prefix = row.number.slice(0, 2)
  if (prefix === 'HE' && /^Mechanical\b/.test(type)) return 'MechanicalHVAC'
  if (prefix === 'EL' && /^Electrical\b/.test(type)) return 'Electrical'
  if (prefix === 'PL' && /^Plumbing\b/.test(type)) return 'Plumbing'
  if (prefix === 'BU' && /^Building (?:Residential|Commercial) /.test(type)) {
    if (/ Pool$/.test(type)) return 'PoolSpaInstallation'
    if (/ Addition$/.test(type)) return 'BuildingAddition'
    if (/ New$/.test(type))
      return type.includes('Residential')
        ? 'ResidentialConstruction'
        : 'CommercialConstruction'
    return 'GeneralBuilding'
  }
}
function eligible(row) {
  return (
    numberPattern.test(row.number) &&
    ['Issued', 'Final Complete', 'CO Issued', 'CC Issued'].includes(
      row.status,
    ) &&
    !!kind(row)
  )
}
function site(value) {
  const line = value.toUpperCase().replace(/\s+/g, ' ').trim()
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+?) ([A-Z]{2,6})(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |STE |APT |# ?)([A-Z0-9-]+))?, ([A-Z .'-]+),? NC (2[78]\d{3})(?:-(\d{4}))?$/.exec(
      line,
    )
  if (
    !m ||
    /^(99999|999999)$/.test(m[1]) ||
    !/[A-Z]/.test(m[3]) ||
    !/[A-Z]/.test(m[7]) ||
    /\b(?:N|E|W|S|NE|NW|SE|SW|UNKNOWN|UNK|UNNAMED|TBD|NONE|NA|NULL|UNASSIGNED|NO ADDRESS|REDACTED|EXEMPT|WITHHELD|PO BOX|P O BOX|VACANT|APT|STE|UNIT)\b/.test(
      [m[3], m[4], m[6], m[7]].join(' '),
    ) ||
    /^(0+|-+)$/.test(m[6])
  )
    throw Error('Missing or ambiguous permit site or unit')
  const full = {
    STREET: 'St',
    ROAD: 'Rd',
    LANE: 'Ln',
    DRIVE: 'Dr',
    COURT: 'Ct',
    PLACE: 'Pl',
    CIRCLE: 'Cir',
    TRAIL: 'Trl',
  }
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: full[m[4]] || m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7],
    state_code: 'NC',
    postal_code: m[8],
    plus_four_postal_code: m[9] || null,
    county_name: 'Cabarrus',
    country_code: 'US',
    route_number: null,
  }
}
const url = origin + '/CABARRUS/Cap/CapHome.aspx?TabName=HOME&module=Permits'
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
  if (!form.ACA_CS_FIELD || !form.__VIEWSTATE)
    throw Error('Cabarrus form unavailable')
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
  if (res.status !== 200) throw Error('Cabarrus form HTTP ' + res.status)
  return tools.cheerio.load(res.text())
}
async function search(tools, date, retryEmpty = true) {
  const home = await tools.http.get(url)
  if (home.status !== 200) throw Error('Cabarrus HTTP ' + home.status)
  const day = date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4)
  const $ = await submit(
    tools,
    tools.cheerio.load(home.text()),
    'btnNewSearch',
    {
      [field + 'StartDate']: day,
      [field + 'EndDate']: day,
      [field + 'PermitNumber']: '',
    },
  )
  const table = $('body').text().replace(/\s+/g, ' ')
  if (
    table.includes(
      'Your search returned no results. Please modify your search criteria',
    )
  ) {
    // Accela can intermittently report no matches for a populated day.
    // Confirm once, then disclose the missing export to list callers.
    if (retryEmpty) return search(tools, date, false)
    return { rows: [] }
  }
  const count =
    table.match(/(\d+) Record results matching your search results/i) ||
    table.match(/Showing 1-\d+ of (\d+)(\+?)/)
  if (!count || !$('[id$="top4btnExport"]').length)
    throw Error('No confirmed Cabarrus daily export')
  // Keep transient WebForms state out of evidence. The public download is the complete search response.
  await submit(
    tools,
    $,
    'dgvPermitList$gdvPermitList$gdvPermitListtop4btnExport',
  )
  const now = new Date()
  const res = await tools.http.request({
    url: exportUrl + '?flag=' + now.getSeconds() + now.getMinutes(),
    headers: { Referer: url },
  })
  if (res.status !== 200 || res.type !== 'text/csv')
    throw Error('Permit CSV unavailable')
  const rows = parse(res.text())
  // The portal truncates its on-screen count at 100+. The CSV includes the remaining rows.
  if (
    (count[2]
      ? rows.length <= Number(count[1])
      : rows.length !== Number(count[1])) ||
    rows.some((r) => r.date !== date)
  )
    throw Error(
      'Wrong date or truncated Cabarrus results ' +
        count[0] +
        ' vs ' +
        rows.length +
        ' on ' +
        rows[0].date,
    )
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
  if (
    Object.keys(params || {}).length ||
    !valid(from) ||
    !valid(to) ||
    from > to
  )
    throw Error('Supply only inclusive record dates')
  const rows = []
  const gaps = []
  let eligible_count = 0
  let total = 0
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10)
    const result = await search(tools, date)
    if (!result.res)
      gaps.push(
        date + ' returned no records twice. No export to confirm count.',
      )
    total += result.rows.length
    eligible_count += result.rows.filter(eligible).length
    for (const r of result.rows.filter(eligible)) {
      // Ambiguous intermediate address components (such as ", AC,") are not unit identifiers.
      try {
        site(r.address)
      } catch {
        continue
      }
      rows.push({ request_identifier: r.number, record_date: r.date })
    }
  }
  return {
    rows,
    portal_total: total,
    eligible_count,
    listed_count: rows.length,
    gaps,
  }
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
    throw Error('Expected an unchanged Cabarrus list row')
  const { rows, res } = await search(tools, input.record_date)
  const row = rows.find((r) => r.number === input.request_identifier)
  if (!row || !eligible(row))
    throw Error('Missing permit or conflicting status')
  site(row.address)
  await tools.capture.save('permits', res)
}
