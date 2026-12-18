const origin = 'https://aca-prod.accela.com'
const exportUrl = origin + '/CITRUS/Export2CSV.ashx'
function validDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}
function parse(text) {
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
  if (quoted) throw Error('Truncated Citrus CSV')
  if (field.trim() || row.length) rows.push([...row, field.trim()])
  if (rows.shift()?.join('|') !== 'Date|Record Number|Record Type|Address|Status|Expiration Date|')
    throw Error('Unexpected Citrus export')
  const seen = new Set()
  let day
  return rows.map((fields) => {
    const [stamp, number, type, address, status, expiration] = fields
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
    return { date, number, type, address, status, expiration }
  })
}
const pattern = /^BLD\d{4}-\d{4,}$/
const types = {
  'AC Change Out Residential Express': 'MechanicalHVAC',
  'Accessory Structure': 'GeneralBuilding',
  'Aluminum Structure': 'GeneralBuilding',
  Commercial: 'CommercialConstruction',
  Residential: 'ResidentialConstruction',
  'Roof Standard': 'Roofing',
  'Residential Roof Express': 'Roofing',
  'Residential Plumbing Express': 'Plumbing',
  'Residential Electrical Express': 'Electrical',
  'Residential Door and Window Express': 'ExteriorOpeningsAndFinishes',
  'Door and Window Replacement': 'ExteriorOpeningsAndFinishes',
  'Pool-Spa': 'PoolSpaInstallation',
  Electrical: 'Electrical',
  Plumbing: 'Plumbing',
  Mechanical: 'MechanicalHVAC',
  Demolition: 'Demolition',
  Generator: 'Electrical',
  Solar: 'Solar',
  'Mobile Home': 'MobileHomeRV',
  'Waterfront Structure': 'DockAndShore',
  Tank: 'GeneralBuilding',
}
// Closed applications alone do not establish issuance.
function eligible(row) {
  return pattern.test(row.number) && row.status === 'Permit Issued' && Object.hasOwn(types, row.type)
}
function site(row) {
  const raw = row.address.toUpperCase().replace(/\s+/g, ' ')
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (AVE|BLVD|BND|CIR|CRES|CT|CV|DR|HWY|LN|LOOP|PATH|PKWY|PL|PT|RD|RUN|ST|TER|TRCE|TRL|WAY|XING)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |SUITE |STE |# ?)([A-Z0-9-]+))?, ([A-Z '-]+) FL (34[46]\d\d)(?:-(\d{4}))?$/.exec(
      raw,
    )
  if (
    !m ||
    !/[A-Z]/.test(m[3]) ||
    !/^[A-Z]{2}/.test(m[7]) ||
    /\b(?:X+|0+|NA|TBA|TBD|NONE|NULL|UNK|TEST|PRIVATE|PENDING|NO STREET|NO NAME|NO ADDRESS|NO CITY|NOT AVAILABLE|UNKNOWN|UNAVAILABLE|UNDETERMINED|UNASSIGNED|UNNAMED|NOT ASSIGNED|CONFIDENTIAL|MASKED|EXEMPT|VACANT|REDACTED|WITHHELD|UNIT|APT|STE|SUITE)\b/.test(
      [m[3], m[6], m[7]].join(' '),
    ) ||
    /\b(?:ST|RD|DR|CT|BLVD|AVE|LN|WAY|PL) \d/.test(m[3])
  )
    throw Error('Missing or ambiguous Citrus permit site')
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: m[6] || null,
    city_name: m[7],
    postal_code: m[8],
    plus_four_postal_code: m[9] || null,
    county_name: 'Citrus',
    state_code: 'FL',
    country_code: 'US',
    route_number: null,
  }
}
const url = origin + '/CITRUS/Cap/CapHome.aspx?module=Building&TabName=Building'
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
  if (!form.ACA_CS_FIELD || !form.__VIEWSTATE) throw Error('Citrus form unavailable')
  Object.assign(form, values, { __EVENTTARGET: main + event, __EVENTARGUMENT: '' })
  const res = await tools.http.request({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', Referer: url, Origin: origin },
    body: Object.entries(form)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  if (res.status !== 200) throw Error('Citrus form HTTP ' + res.status)
  return tools.cheerio.load(res.text())
}
async function search(tools, date) {
  const home = await tools.http.get(url)
  if (home.status !== 200) throw Error('Citrus HTTP ' + home.status)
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
  if (res.status !== 200 || res.type !== 'text/csv') throw Error('Citrus export unavailable')
  const rows = parse(res.text())
  if (
    rows.length !== Number(count[1]) ||
    rows.some((r) => r.date !== date) ||
    new Set(rows.map((r) => r.number)).size !== rows.length
  )
    throw Error('Truncated or conflicting Citrus results')
  return { rows, res }
}
export async function list({ from, to, params, tools }) {
  if (!validDate(from) || !validDate(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('Expected only inclusive Citrus search dates')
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
    throw Error('Expected an unchanged Citrus listing')
  const { rows, res } = await search(tools, input.record_date)
  const row = rows.find((r) => r.number === input.request_identifier)
  if (!row || !eligible(row)) throw Error('Permit missing or no longer eligible')
  site(row)
  await tools.capture.save('permit', res)
}
