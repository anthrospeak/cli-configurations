function clerk(tools) {
  // The Clerk Property Index disclaimer link establishes a guest session. Keep
  // the forms, cookie jar and viewer request IDs local. Capture only the public PDF.
  const rootClerk = 'https://cotthosting.com'
  const viewer = rootClerk + '/GAHoustonExternal/HTML5Viewer/'
  async function visit(url, body) {
    let r =
      body == null
        ? await tools.http.get(url)
        : await tools.http.request({
            url,
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body,
          })
    for (let i = 0; i < 6 && [301, 302, 303].includes(r.status); i++) {
      const next = new URL(r.headers.location, r.url)
      if (next.origin !== rootClerk || !next.pathname.startsWith('/GAHoustonExternal/'))
        throw Error('Unexpected redirect')
      r = await tools.http.get(next.href)
    }
    if (r.status !== 200) throw Error('eSearch HTTP ' + r.status)
    return r
  }
  const load = (r) => tools.cheerio.load(r.text())
  function post(r, fields) {
    const $ = load(r)
    if (!/Guest User/.test($('body').text()) || $('[data-sitekey]').length || !$('#aspnetForm').length)
      throw Error('Public guest form unavailable')
    const form = {}
    $('input[type=hidden][name],input[type=text][name]').each((_, el) => {
      form[$(el).attr('name')] = $(el).attr('value') || ''
    })
    $('select[name]').each((_, el) => {
      const value = $(el).val()
      if (typeof value === 'string') form[$(el).attr('name')] = value
    })
    return visit(
      r.url,
      Object.entries({ ...form, ...fields })
        .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
        .join('&'),
    )
  }

  async function daily(day) {
    let form = await visit(rootClerk + "/GAHoustonExternal/LandRecords/protected/SrchQuickName.aspx")
    if (!load(form)('#ctl00_cphMain_btnSearch').length)
      form = await post(form, { ctl00$NavMenuIdxRec$btnNav_IdxRec_Date: 'Date Range' })
    const $ = load(form)
    const kind = $('#ctl00_cphMain_SrchIndexInformation1_lbKinds option')
      .filter((_, el) => $(el).text().trim() === 'SECURITY DEED')
      .val()
    if (!kind || !$('#ctl00_cphMain_SrchDates1_txtFiledFrom').length)
      throw Error('Date search unavailable')
    const date = day.slice(5, 7) + '/' + day.slice(8) + '/' + day.slice(0, 4)
    const result = await post(form, {
      ctl00$cphMain$SrchDates1$txtFiledFrom: date,
      ctl00$cphMain$SrchDates1$txtFiledThru: date,
      ctl00$cphMain$SrchIndexInformation1$lbIndexTypes: 'GLR',
      ctl00$cphMain$SrchIndexInformation1$lbKinds: kind,
      ctl00$cphMain$btnSearch: 'Search',
    })
    const table = load(result)
    const body = table('body').text().replace(/\s+/g, ' ')
    const dates = table('#ctl00_srchCriteria_lblSearchCriteria .SearchCriteriaValue')
      .toArray()
      .map((el) => table(el).text().trim())
    if (dates.filter((x) => x === date).length !== 2) throw Error('Unconfirmed date range')
    const match = /Displaying records 1 - (\d+) of (\d+)/i.exec(body)
    if (!match && /your search did not return any results/i.test(body)) return { result, items: [] }
    if (!match || match[1] !== match[2]) throw Error('Incomplete clerk search')
    const items = []
    let total = 0
    table('#ctl00_cphMain_lrrgResults_cgvResults tr').each((_, el) => {
      const cells = table(el).children('td')
      if (cells.length < 14 || cells.eq(2).text().trim() === 'Index') return
      total++
      const cell = (n) => cells.eq(n).text().trim()
      if (cell(2) !== 'GLR' || cell(5) !== 'SECURITY DEED') return
      const ref = cell(10).replace(/\s/g, '')
      const pos = /Image\$(\d+)/.exec(cells.eq(13).find('a').attr('href') || '')
      if (!pos || !cell(3).startsWith(date) || !/^\d+\/\d+$/.test(ref))
        throw Error('Missing image or inconsistent recording date')
      const [book, page] = ref.split('/')
      const row = { date: cell(3).split(/\s/)[0], book, page, pages: parseInt(cell(13), 10) }
      check(row)
      items.push({ row, position: pos[1] })
    })
    if (total !== Number(match[2])) throw Error('Incomplete clerk table ' + total + ' of ' + match[2])
    return { result, items }
  }
  return { daily, post, visit, viewer, load }
}
function check(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'book,date,page,pages' ||
    typeof row.date !== 'string' ||
    !/^\d\d\/\d\d\/\d{4}$/.test(row.date) ||
    ![row.book, row.page].every((x) => typeof x === 'string' && /^\d{1,6}$/.test(x)) ||
    !Number.isInteger(row.pages) ||
    row.pages < 1
  )
    throw Error('Expected intact dated clerk row')
  const [month, day, year] = row.date.split('/')
  const iso = year + '-' + month + '-' + day
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid recording date')
  return iso
}
export async function list({ from, to, params = {}, tools }) {
  if (
    Object.keys(params).length ||
    from > to ||
    ![from, to].every((v) => /^\d{4}-\d\d-\d\d$/.test(v) && new Date(v).toISOString().startsWith(v))
  )
    throw Error('Use recording dates only')
  const rows = [],
    seen = new Set()
  for (let d = from; d <= to; d = new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10)) {
    const { items } = await clerk(tools).daily(d)
    for (const { row } of items) {
      const key = row.book + '/' + row.page
      if (seen.has(key)) throw Error('Duplicate security deed in date range')
      seen.add(key)
      rows.push(row)
    }
  }
  return { rows, portal_total: rows.length, listed_count: rows.length, truncated: false, gaps: [] }
}
export async function fetch({ input, params = {}, tools }) {
  if (Object.keys(params).length) throw Error('No additional selectors')
  const day = check(input)
  const { daily, post, load, visit, viewer } = clerk(tools)
  const { result, items } = await daily(day)
  const matches = items.filter(({ row }) => row.book === input.book && row.page === input.page)
  if (matches.length !== 1 || matches[0].row.pages !== input.pages)
    throw Error('Missing, ambiguous or conflicting security deed')
  const { row: record, position } = matches[0]
  const view = await post(result, {
    __EVENTTARGET: 'ctl00$cphMain$lrrgResults$cgvResults',
    __EVENTARGUMENT: 'Image$' + position,
  })
  const v = load(view)
  const key = v('#ctl00_cphMain_RequestID').val()
  const pages = v('#ctl00_cphMain_IdxArray').val()?.split(';')
  if (
    !v('#PrintSelected').length ||
    !/^[a-f\d-]{36}$/i.test(key) ||
    pages?.length !== record.pages ||
    !pages.every((x) => /^\d+$/.test(x))
  )
    throw Error('Deed viewer does not expose a complete public PDF')
  // The guest Print Selected Pages preview generates a PDF in the session.
  await visit(viewer + 'print.aspx', key + ';' + pages.slice(0, 4).join(';') + ';')
  await visit(viewer + 'wscottfilexfer.asmx/Print?RequestId=' + key)
  const pdf = await visit(viewer + 'wscottfilexfer.asmx/RetrieveCachedPDF?g=' + Math.random())
  if (pdf.type !== 'application/pdf') throw Error('No public PDF returned')

  await tools.capture.save(
    ['sd', record.book, record.page, record.pages, day.replace(/-/g, '')].join('-'),
    pdf,
  )
}
