const origin = 'https://aca-prod.accela.com'
const exportUrl = origin + '/BREVARD/Export2CSV.ashx'
function iso(date) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date)
  if (!m) throw Error('Missing application date')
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
    header?.join('|') !==
    'Application #|Status|Application Type|Date|Address|Expiration Date|Short Notes|'
  )
    throw Error('Unexpected BASS CSV header')
  return rows.map((fields) => {
    const [number, status, type, date, address] = fields
    if (fields.length !== 8 || !number || !type) throw Error('Incomplete BASS row')
    return { number, status, type, date: iso(date), address }
  })
}
const url = origin + '/BREVARD/Cap/CapHome.aspx?module=Building&TabName=Building'
const main = 'ctl00$PlaceHolderMain$'
const field = main + 'generalSearchForm$txtGS'
function check(params) {
  if (params?.acceptDisclaimer !== true || Object.keys(params).length !== 1)
    throw Error('Confirm Brevard County permit search terms with acceptDisclaimer')
}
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
  if (!form.ACA_CS_FIELD || !form.__VIEWSTATE) throw Error('BASS form unavailable')
  Object.assign(form, values, { __EVENTTARGET: main + event, __EVENTARGUMENT: '' })
  const res = await tools.http.request({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', Referer: url, Origin: origin },
    body: Object.entries(form)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  if (res.status !== 200) throw Error('BASS form HTTP ' + res.status)
  return tools.cheerio.load(res.text())
}
async function search(tools, date) {
  const home = await tools.http.get(url)
  if (home.status !== 200) throw Error('BASS HTTP ' + home.status)
  const day = date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4)
  const $ = await submit(tools, tools.cheerio.load(home.text()), 'btnNewSearch', {
    [field + 'StartDate']: day,
    [field + 'EndDate']: day,
    [field + 'PermitNumber']: '',
  })
  const table = $('body').text().replace(/\s+/g, ' ')
  if (table.includes('Your search returned no results. Please modify your search criteria')) return { rows: [] }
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
  if (res.status !== 200 || res.type !== 'text/csv') throw Error('BASS export unavailable')
  const rows = parse(res.text())
  if (
    rows.length !== Number(count[1]) ||
    rows.some((r) => r.date !== date) ||
    new Set(rows.map((r) => r.number)).size !== rows.length
  )
    throw Error('Truncated or conflicting BASS results')
  return { rows, res }
}
export async function list({ from, to, params, tools }) {
  check(params)
  const rows = []
  let total = 0
  for (let day = Date.parse(from); day <= Date.parse(to); day += 86400000) {
    const result = await search(tools, new Date(day).toISOString().slice(0, 10))
    total += result.rows.length
    for (const row of result.rows)
      if (/^\d{2}BC\d+$/.test(row.number) && ['Issued', 'Final'].includes(row.status))
        rows.push({ request_identifier: row.number, application_date: row.date })
  }
  return { rows, portal_total: total, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  check(params)
  if (
    Object.keys(input).sort().join() !== 'application_date,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^\d{2}BC\d+$/.test(input.request_identifier) ||
    typeof input.application_date !== 'string' ||
    !/^\d{4}-\d\d-\d\d$/.test(input.application_date) ||
    new Date(input.application_date).toISOString().slice(0, 10) !== input.application_date
  )
    throw Error('Expected the unchanged permit listing')
  const { rows, res } = await search(tools, input.application_date)
  const selected = rows.filter((r) => r.number === input.request_identifier)
  if (selected.length !== 1 || !['Issued', 'Final'].includes(selected[0].status))
    throw Error('Missing or conflicting application')
  await tools.capture.save('permit', res)
}
