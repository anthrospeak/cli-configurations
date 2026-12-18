const origin = 'https://aca-prod.accela.com'
const exportUrl = origin + '/MARTINCO/Export2CSV.ashx'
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
  if (quoted) throw Error('Truncated Accela CSV')
  if (field.trim() || row.length) rows.push([...row, field.trim()])
  if (
    rows.shift()?.join('|') !==
    'Application Date|Record Number|Record Type|Address|Status|Project Name|Description|Expiration Date|Kiva Hist T #|'
  )
    throw Error('Unexpected Accela export')
  const seen = new Set()
  let day
  return rows.map((fields) => {
    const [stamp, number, type, address, status, project, description] = fields
    const date = stamp.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
    if (
      fields.length !== 10 ||
      !number ||
      !type ||
      !validDate(date) ||
      (day && date !== day) ||
      seen.has(number)
    )
      throw Error('Incomplete or conflicting daily export')
    seen.add(number)
    day = date
    return { date, number, type, description, project, address, status }
  })
}
function address(street, city, postal, state = 'FL', site = true) {
  const line = clean(street).toUpperCase()
  city = clean(city).toUpperCase()
  const a =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+?) (ALY|AVE|BLVD|BND|BR|CIR|CRES|CSWY|CT|CTR|CV|DR|FRK|HOLW|HWY|ISLE|KNL|KNLS|LN|LOOP|MEWS|OVAL|PARK|PASS|PATH|PIKE|PKWY|PL|PLZ|PT|RD|RUN|SQ|ST|TER|TRCE|TRL|VLG|VW|WAY|XING)(?: (N|S|E|W|NE|NW|SE|SW))?(?:,? (?:UNIT |APT |SUITE |STE |# ?)([A-Z0-9-]+))?$/.exec(
      line,
    )
  const z = postal && /^(\d{5})(?:-(\d{4}))?$/.exec(postal)
  if (
    !a ||
    !/[A-Z]/.test(a[3]) ||
    !/^[A-Z][A-Z '-]*$/.test(city) ||
    [a[3], city, a[6]].some(
      (v) =>
        v &&
        /^(?:X+|0+|NA|TBD|NONE|NULL|UNK|NO ADDRESS|NO NAME|PRIVATE)$|\b(?:CONFIDENTIAL|EXEMPT|VACANT|REDACTED|UNASSIGNED|UNKNOWN|UNNAMED|WITHHELD|NOT ASSIGNED|UNIT|APT|STE|SUITE)\b/.test(
          v,
        ),
    ) ||
    (postal && (!z || /^0+$/.test(z[1]) || (site && !/^3[234]/.test(z[1]))))
  )
    throw Error('Incomplete, conflicting or ambiguous street address')
  return {
    country_code: 'US',
    state_code: state,
    county_name: site ? 'Martin' : undefined,
    street_number: a[1],
    street_pre_directional_text: a[2] || null,
    street_name: a[3],
    street_suffix_type: a[4][0] + a[4].slice(1).toLowerCase(),
    street_post_directional_text: a[5] || null,
    unit_identifier: a[6] || null,
    city_name: city,
    postal_code: z?.[1] || null,
    plus_four_postal_code: z?.[2] || null,
    route_number: null,
  }
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const pattern = /^(?:BLD|BAC|BSHU|BROOF|BELE|BPLM|BPL|BACC|BRR|BFEN|BGEN|BGAS|BSFR|BSPW|BPE|BGL)\d{10}$/
const statuses = {
  DONE: 'Completed',
  Issued: 'Permitted',
  'Closed-Certificate Issued': 'Completed',
  'Closed-Finaled': 'Completed',
  'Closed-Final Inspection': 'Completed',
}
function eligible(row) {
  return (
    pattern.test(row.number) &&
    Object.hasOwn(statuses, row.status) &&
    !/(revision|extension|renewal|review only|amendment)/i.test(row.type)
  )
}
function site(row) {
  const parts = /^(.+?),\s*([A-Z '\-]+) FL (\d{5}(?:-\d{4})?)$/.exec(clean(row.address).toUpperCase())
  if (!parts) throw Error('Unclear permit address')
  // In the public CSV a unit can occupy its own comma-separated field
  // within the quoted street address, before the city.
  const street = parts[1].replace(/, ([A-Z0-9]+(?:-[A-Z0-9]+)?)$/, ' UNIT $1')
  const a = address(street, parts[2], parts[3])
  for (const m of (row.project + ' ' + row.description).matchAll(
    /\b(?:UNIT|APT|SUITE|STE)\s*#?\s*(\d+[A-Z]?|[A-Z])\b/gi,
  ))
    if (m[1].toUpperCase() !== a.unit_identifier) throw Error('Unconfirmed permit unit')
  return a
}
const url = origin + '/MARTINCO/Cap/CapHome.aspx?module=Building&TabName=Building'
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
  if (!form.ACA_CS_FIELD || !form.__VIEWSTATE) throw Error('Accela form unavailable')
  Object.assign(form, values, { __EVENTTARGET: main + event, __EVENTARGUMENT: '' })
  const res = await tools.http.request({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', Referer: url, Origin: origin },
    body: Object.entries(form)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  if (res.status !== 200) throw Error('Accela form HTTP ' + res.status)
  return tools.cheerio.load(res.text())
}
async function search(tools, date) {
  const home = await tools.http.get(url)
  if (home.status !== 200) throw Error('Accela HTTP ' + home.status)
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
    table.match(/(\d+)(\+?) Record results matching your search results/i) ||
    table.match(/Showing 1-\d+ of (\d+)(\+?)/)
  if (!count || !$('[id$="top4btnExport"]').length) throw Error('No confirmed permit results')
  // WebForms postbacks contain session state. Capture only the complete public CSV download.
  await submit(tools, $, 'dgvPermitList$gdvPermitList$gdvPermitListtop4btnExport')
  const now = new Date()
  const res = await tools.http.request({
    url: exportUrl + '?flag=' + now.getSeconds() + now.getMinutes(),
    headers: { Referer: url },
  })
  if (res.status !== 200 || res.type !== 'text/csv') throw Error('Accela export unavailable')
  if (/sessionid|access_token|client_secret|__viewstate|aca_cs_field/i.test(res.text()))
    throw Error('Unexpected response metadata')
  const rows = parse(res.text())
  if (
    // The grid reports "100+" on busy days, the CSV contains the actual rows.
    (count[2] ? rows.length <= Number(count[1]) || rows.length >= 1000 : rows.length !== Number(count[1])) ||
    rows.some((r) => r.date !== date) ||
    new Set(rows.map((r) => r.number)).size !== rows.length
  )
    throw Error('Truncated or conflicting Accela results')
  return { rows, res }
}
export async function list({ from, to, params, tools }) {
  if (!validDate(from) || !validDate(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('Expected only inclusive Accela search dates')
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
      rows.push({
        request_identifier: row.number,
        application_date: row.date,
        address: row.address,
        type: row.type,
        status: row.status,
      })
    }
  }
  return { rows, portal_total, ambiguous_sites, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(params ?? {}).length ||
    Object.keys(input).sort().join() !== 'address,application_date,request_identifier,status,type' ||
    typeof input.request_identifier !== 'string' ||
    !pattern.test(input.request_identifier) ||
    !['address', 'type', 'status'].every((k) => typeof input[k] === 'string' && input[k]) ||
    !validDate(input.application_date)
  )
    throw Error('Expected an unchanged Accela listing')
  const { rows, res } = await search(tools, input.application_date)
  const row = rows.find((r) => r.number === input.request_identifier)
  if (!row || !eligible(row) || ['address', 'type', 'status'].some((k) => row[k] !== input[k]))
    throw Error('Permit missing or no longer eligible')
  site(row)
  await tools.capture.save('permit', res)
}
