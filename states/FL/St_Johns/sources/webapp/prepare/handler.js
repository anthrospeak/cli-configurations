const base = 'https://webapp.sjcfl.us/WATSWebX/Permit/'
const pages = ['BLPermit', 'ProjData', 'Inspection']
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function dateOk(s) {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function date(raw) {
  const a = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: \d{1,2}:\d\d:\d\d [AP]M)?$/.exec(text(raw))
  const iso = a && [a[3], a[1].padStart(2, '0'), a[2].padStart(2, '0')].join('-')
  if (!dateOk(iso)) throw Error('Invalid permit date')
  return iso
}
function query(id) {
  return { PermitNo: [id], PopUp: ['1'] }
}
function verify($, page, id) {
  const heading = page === 'BLPermit' ? '#LabelPgTitle' : '#cphBody_lblHdr'
  if (
    $(heading).length !== 1 ||
    text(
      $(heading)
        .html()
        ?.replace(/<br\s*\/?>.*/is, '')
        .replace(/<[^>]*>/g, ''),
    ) !==
      (page === 'BLPermit' ? 'Building ' : '') + 'Permit # ' + id ||
    $('form#form1').attr('action') !== './' + page + '.aspx?PermitNo=' + id + '&PopUp=1'
  )
    throw Error('Unexpected or conflicting ' + page + ' record')
}
async function search(tools, day) {
  const url = base + 'SearchPermit.aspx'
  const home = await tools.http.get(url)
  if (home.status !== 200) throw Error('Permit search HTTP ' + home.status)
  const form = tools.cheerio.load(home.text())
  const fields = {}
  form('input[type=hidden][name]').each((_, el) => {
    fields[form(el).attr('name')] = form(el).val() || ''
  })
  if (
    !fields.__VIEWSTATE ||
    !form('#cphBody_ddPermitType option[value="1"]').text().includes('Building Permit')
  )
    throw Error('Unavailable permit form')
  const dateText = day.slice(5, 7) + '/' + day.slice(8) + '/' + day.slice(0, 4)
  for (const [k, v] of Object.entries({
    btnSearch: 'Search',
    ddPermitType: '1',
    ddPU: '101',
    TextBoxFromDt: dateText,
    TextBoxToDt: dateText,
  }))
    fields['ctl00$cphBody$' + k] = v
  let response = await tools.http.request({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: Object.entries(fields)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  if (response.status === 302) {
    const dest = response.headers.location
    const path = dest?.replace(/^https:\/\/webapp\.sjcfl\.us/, '').replace(/^\/WATSWebX\/Permit\//i, '')
    if (!/^Search(?:Results|Permit)\.aspx\?/i.test(path)) throw Error('Unexpected search redirect')
    response = await tools.http.get(base + path)
  }
  if (response.status !== 200) throw Error('Permit results HTTP ' + response.status)
  const $ = tools.cheerio.load(response.text())
  if (/Maximum record retrieved|List is incomplete/i.test($('body').text()))
    throw Error('Truncated permit report')
  const ids = ($('#cphBody_hidClientIDs').val() || '').split(';').filter(Boolean)
  const action = decodeURIComponent($('form#form1').attr('action') || '')
  if (
    !action.startsWith('./SearchResults.aspx?PermitType=1&') ||
    !action.includes('&FromDt=' + dateText + '&ToDt=' + dateText + '&')
  )
    throw Error('Unexpected issue date search')
  // Empty WATS days retain the legend and an empty ID control, with no grid.
  if (
    !ids.length &&
    $('#cphBody_hidClientIDs').length === 1 &&
    !$('#cphBody_gvSearch').length &&
    text($('#cphBody_Label5').text()) === 'Open'
  )
    return []
  const rows = [],
    seen = new Set()
  $('#cphBody_gvSearch tr').each((_, tr) => {
    const cells = $(tr).children('td')
    if (!cells.length) return
    const id = text(cells.eq(0).text())
    if (
      cells.length !== 5 ||
      !/^1\d{7}$/.test(id) ||
      seen.has(id) ||
      date(cells.eq(3).text()) !== day ||
      cells.eq(0).find('a').attr('href') !== "javascript:PopPermit('" + id + "');"
    )
      throw Error('Invalid or conflicting permit list row')
    seen.add(id)
    // Property use 101 is the single-family building permit series.
    if (text(cells.eq(2).text()) !== '101') throw Error('Unexpected building use code')
    rows.push({ permit_number: id, issue_date: day })
  })
  if (
    !ids.length ||
    ids.length !== seen.size ||
    ids.some((id) => !seen.has(id)) ||
    new Set(ids).size !== ids.length
  )
    throw Error('Permit count mismatch')
  return rows
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length || !dateOk(from) || !dateOk(to) || from > to)
    throw Error('Issue dates only')
  const rows = []
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += 86400000)
    rows.push(...(await search(tools, new Date(ms).toISOString().slice(0, 10))))
  if (new Set(rows.map((r) => r.permit_number)).size !== rows.length) throw Error('Repeated permit')
  return { rows, portal_total: rows.length, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  const id = input?.permit_number
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {})
      .sort()
      .join() !== 'issue_date,permit_number' ||
    typeof id !== 'string' ||
    !/^1\d{7}$/.test(id) ||
    !dateOk(input.issue_date)
  )
    throw Error('Expected unchanged permit list row')
  for (const page of pages) {
    const response = await tools.http.request({
      method: 'GET',
      url: base + page + '.aspx',
      multiValueQueryString: query(id),
    })
    if (
      response.status !== 200 ||
      /sessionid|password|__RequestVerificationToken|csrf|access_token|captcha|authorization/i.test(
        response.text(),
      )
    )
      throw Error('Unexpected permit response')
    const $ = tools.cheerio.load(response.text())
    verify($, page, id)
    if (
      page === 'BLPermit' &&
      (date($('#cphBody_txtIssueDt').val()) !== input.issue_date ||
        !/^SINGLE FAMILY RESIDENCE$/i.test(text($('#cphBody_txtPropUse').val())))
    )
      throw Error('Permit differs from list')
    if (page === 'ProjData' && $('#cphBody_ddPU option:selected').attr('value') !== '101')
      throw Error('Project use differs from permit list')
    await tools.capture.save(page.toLowerCase(), response)
  }
}
