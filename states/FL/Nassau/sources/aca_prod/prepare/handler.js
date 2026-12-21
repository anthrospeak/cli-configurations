const origin = 'https://aca-prod.accela.com'
const exportUrl = origin + '/NASSAU/Export2CSV.ashx'
function validDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}
function parse(text) {
  text = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const rows = []
  let row = [],
    field = '',
    quoted = false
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
  if (quoted) throw Error('Truncated Nassau CSV')
  if (field.trim() || row.length) rows.push([...row, field.trim()])
  if (rows.shift()?.join('|') !== 'Date|Record Number|Record Type|Project Name|Address|Status|')
    throw Error('Unexpected Nassau export')
  const seen = new Set()
  let day
  return rows.map((fields) => {
    const [stamp, number, type, project, address, status] = fields
    const date = stamp.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
    if (
      fields.length !== 7 ||
      fields[6] !== '' ||
      !number ||
      !type ||
      !validDate(date) ||
      (day && date !== day) ||
      seen.has(number)
    )
      throw Error('Incomplete or conflicting daily export')
    seen.add(number)
    day = date
    return { date, number, type, project, address, status }
  })
}

const pattern = /^BD-(?:[A-Z]+-){1,3}\d{2}-\d{5}$/
const types = {
  'Residential New Construction': 'ResidentialConstruction',
  'Commercial New Construction': 'CommercialConstruction',
  'Reroof Permit': 'Roofing',
  'Gas Permit': 'GasInstallation',
  'Solar Permit': 'Solar',
  'Sign Permit': 'GeneralBuilding',
  'Demolition Permit': 'Demolition',
  'Mobile Home Permit': 'MobileHomeRV',
}
for (const sector of ['Residential', 'Commercial']) {
  for (const [name, type] of Object.entries({
    Plumbing: 'Plumbing',
    Pool: 'PoolSpaInstallation',
    Mechanical: 'MechanicalHVAC',
    Electrical: 'Electrical',
    Fire: 'FireProtectionSystem',
    Gas: 'GasInstallation',
    Solar: 'Solar',
    Roofing: 'Roofing',
    Addition: 'BuildingAddition',
    Demolition: 'Demolition',
  }))
    types[sector + ' ' + name + ' Permit'] = type
}
// Legacy imports and applications in review do not establish actual permits.
const statuses = {
  'Closed - Complete': 'Completed',
  'Inspections Pending': 'Permitted',
  'Permit Issued': 'Permitted',
  Issued: 'Permitted',
}
function eligible(row) {
  return (
    pattern.test(row.number) &&
    Object.hasOwn(statuses, row.status) &&
    Object.hasOwn(types, row.type)
  )
}
function site(row) {
  const raw = row.address.toUpperCase().replace(/\s+/g, ' ')
  // Some sites print just a route designation or an unsuffixed street name.
  const route = /^([1-9]\d*) ((?:CR|SR|US) ([1-9]\d*[A-Z]?)), ([A-Z '-]+) FL (320\d\d)$/.exec(raw)
  const bare = /^([1-9]\d*) ([A-Z]{2,} [A-Z]{2,}), ([A-Z '-]+) FL (320\d\d)$/.exec(raw)
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (AVE|BLVD|BND|CIR|CRES|CT|CV|DR|HWY|LN|LOOP|PATH|PKWY|PL|PT|RD|RUN|ST|TER|TRCE|TRL|WAY|XING)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |APT |SUITE |STE |# ?)([A-Z0-9-]+))?, (?:([A-Z '-]+) FL )?(320\d\d)(?:-(\d{4}))?$/.exec(
      raw,
    ) ||
    (route && [raw, route[1], null, route[2], null, null, null, route[4], route[5]]) ||
    (bare && [raw, bare[1], null, bare[2], null, null, null, bare[3], bare[4]])
  if (
    !m ||
    (m[6] && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(m[6])) ||
    !/[A-Z]/.test(m[3]) ||
    (m[7] && !/^[A-Z]{2}/.test(m[7])) ||
    /\b(?:X+|0+|NA|TBA|TBD|NONE|NULL|UNK|TEST|PRIVATE|PENDING|NO STREET|NO NAME|NO ADDRESS|NO CITY|NOT AVAILABLE|UNKNOWN|UNAVAILABLE|UNDETERMINED|UNASSIGNED|UNNAMED|NOT ASSIGNED|CONFIDENTIAL|MASKED|EXEMPT|VACANT|REDACTED|WITHHELD|UNIT|APT|STE|SUITE|PO BOX|MULTIPLE|INVALID|MISSING|NOT PROVIDED|UNLISTED|UNDEFINED|NOT APPLICABLE|NOT KNOWN|NO SITUS|NO LOCATION|ADDRESS|NONAME|TO BE ASSIGNED|UNDEVELOPED|UNDISCLOSED|UNIDENTIFIED|NOT LISTED|NOT YET|NO SITE|NO NUMBER|TBA|NO ROAD|NO NAME|STREET NAME|NOT FOUND|ADDRESS PENDING|UNDEFINED|UNSPECIFIED|RESTRICTED)\b/.test(
      [m[3], m[6], m[7]].join(' '),
    ) ||
    /\b(?:ST|RD|DR|CT|BLVD|AVE|LN|WAY|PL) \d|\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(m[3])
  )
    throw Error('Ambiguous Nassau permit site')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4] ? m[4][0] + m[4].slice(1).toLowerCase() : null,
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7] || null,
    postal_code: m[8],
    plus_four_postal_code: m[9] || null,
    county_name: 'Nassau',
    state_code: 'FL',
    country_code: 'US',
    route_number: route?.[3] || null,
  }
}
const url = origin + '/NASSAU/Cap/CapHome.aspx?module=Building&TabName=Building'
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
  if (!form.ACA_CS_FIELD || !form.__VIEWSTATE) throw Error('Nassau form unavailable')
  Object.assign(form, values, { __EVENTTARGET: main + event, __EVENTARGUMENT: '' })
  const res = await tools.http.request({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', Referer: url, Origin: origin },
    body: Object.entries(form)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  if (res.status !== 200) throw Error('Nassau form HTTP ' + res.status)
  return tools.cheerio.load(res.text())
}
async function search(tools, date) {
  const home = await tools.http.get(url)
  if (home.status !== 200) throw Error('Nassau HTTP ' + home.status)
  const day = date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4)
  const $ = await submit(tools, tools.cheerio.load(home.text()), 'btnNewSearch', {
    [field + 'StartDate']: day,
    [field + 'EndDate']: day,
    [field + 'PermitNumber']: '',
  })
  const table = $('body').text().replace(/\s+/g, ' ')
  if (table.includes('Your search returned no results. Please modify your search criteria'))
    return { rows: [] }
  const count =
    table.match(/(\d+) Record results matching your search results/i) ||
    table.match(/Showing 1-\d+ of (\d+)/)
  if (!count || !$('[id$="top4btnExport"]').length) throw Error('No confirmed permit results')
  // WebForms postbacks contain session state. Capture only the complete public CSV download.
  await submit(tools, $, 'dgvPermitList$gdvPermitList$gdvPermitListtop4btnExport')
  const now = new Date()
  const res = await tools.http.request({
    url: exportUrl + '?flag=' + now.getSeconds() + now.getMinutes(),
    headers: { Referer: url },
  })
  if (res.status !== 200 || res.type !== 'text/csv') throw Error('Nassau export unavailable')
  const rows = parse(res.text())
  if (
    rows.length !== Number(count[1]) ||
    rows.some((r) => r.date !== date) ||
    new Set(rows.map((r) => r.number)).size !== rows.length
  )
    throw Error('Truncated or conflicting Nassau results')
  return { rows, res }
}
export async function list({ from, to, params, tools }) {
  if (!validDate(from) || !validDate(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('Expected only inclusive Nassau search dates')
  const rows = []
  let portal_total = 0,
    ambiguous_sites = 0
  for (let day = Date.parse(from); day <= Date.parse(to); day += 86400000) {
    const result = await search(tools, new Date(day).toISOString().slice(0, 10))
    portal_total += result.rows.length
    for (const row of result.rows) {
      if (!eligible(row)) continue
      try {
        site(row)
      } catch {
        ambiguous_sites++
        continue
      }
      rows.push({ request_identifier: row.number, record_date: row.date })
    }
  }
  return { rows, portal_total, ambiguous_sites, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(params ?? {}).length ||
    Object.keys(input).sort().join() !== 'record_date,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !pattern.test(input.request_identifier) ||
    !validDate(input.record_date)
  )
    throw Error('Expected an unchanged Nassau listing')
  const { rows, res } = await search(tools, input.record_date)
  const row = rows.find((r) => r.number === input.request_identifier)
  if (!row || !eligible(row)) throw Error('Permit missing or no longer eligible')
  site(row)
  await tools.capture.save('permit', res)
}
