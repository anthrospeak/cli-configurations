function clerk(tools) {
  // Rowan County eSearch offers anonymous guest access. Keep
  // the forms, cookie jar and viewer request IDs local. Capture only the public PDF.
  const rootClerk = 'https://rod.rowancountync.gov'
  const viewer = rootClerk + '/external/HTML5Viewer/'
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
      if (next.origin !== rootClerk || !next.pathname.startsWith('/external/'))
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
      if ($(el).is('[multiple]')) return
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
    let form = await visit(rootClerk + '/external/')
    const login=load(form)
    if(!/Rowan County/i.test(login('body').text())||login('[data-sitekey]').length||login('[name="ctl00$cphMain$blkLogin$btnGuestLogin"]').length!==1) throw Error('Guest access unavailable')
    const fields={'ctl00$cphMain$blkLogin$btnGuestLogin':'Sign in as a Guest'}
    login('input[type=hidden][name]').each((_,el)=>{fields[login(el).attr('name')]=login(el).attr('value')||''})
    form=await visit(form.url,Object.entries(fields).map(([k,v])=>encodeURIComponent(k)+'='+encodeURIComponent(v)).join('&'))
    if (
      load(form)('[name="ctl00$NavMenuIdxRec$btnNav_IdxRec_Date_NEW"]').length &&
      !load(form)('[id$="_ucSrchDates_btnSearch"]').length
    )
      form = await post(form, { ctl00$NavMenuIdxRec$btnNav_IdxRec_Date_NEW: 'Date Range' })
    const $ = load(form)
    if (
      !/Rowan County, North Carolina Register of Deeds/i.test($('body').text().replace(/\s+/g, ' ')) ||
      !$('[id$="_ucSrchDates_btnSearch"]').length
    )
      throw Error(
        'Rowan date range form unavailable ' +
          $('title').text() +
          ' ' +
          $('[id$="_ucSrchDates_btnSearch"]').length +
          ' ' +
          $('body')
            .text()
            .replace(/\s+/g, ' ')
            .match(/Rowan County.{0,65}/i)?.[0],
      )
    const date = day.slice(5, 7) + '/' + day.slice(8) + '/' + day.slice(0, 4)
    const prefix = 'ctl00$cphMain$tcMain$tpNewSearch$ucSrchDates$'
    const result = await post(form, {
      [prefix + 'txtFiledFrom']: date,
      [prefix + 'txtFiledThru']: date,
      [prefix + 'btnSearch']: 'Search',
    })
    const table = load(result)
    const clean = (x) => x.replace(/\s+/g, ' ').trim()
    const body = clean(
      table('body')
        .html()
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/g, ' '),
    )
    if (!body.includes('Date From ' + date + ' Date Thru ' + date))
      throw Error(
        'Unconfirmed date range ' +
          table('title').text() +
          ' ' +
          body.match(/Your search returned.{0,160}/i)?.[0],
      )
    const total = /Your search returned (\d+) results?/i.exec(body)
    if (!total) throw Error('Missing search count')
    const items = [],
      seen = new Set()
    const grid = table('table[id$="_cpgvInstruments"]')
    const rows = grid
      .children('tbody')
      .children('tr')
      .toArray()
      .filter((el) => table(el).children('td').length)
    if (rows.length !== +total[1])
      throw Error('Incomplete date search: ' + rows.length + ' of ' + total[1])
    for (const el of rows) {
      const cells = table(el).children('td')
      const cell = (i) => clean(cells.eq(i).text())
      if (cell(2) !== 'CRP' || !['D/T', 'MORTGAGE', 'MTG'].includes(cell(3))) continue
      if (cell(1) !== date)
        throw Error(
          'Conflicting date or index format ' +
            cells.length +
            ' ' +
            cell(0).slice(0, 15) +
            ' ' +
            cell(1).slice(0, 15),
        )
      const bookPage = clean(table(el).find('a[id$="_lbDocument_BookPageSuffix"]').text()).replace(
        /\s/g,
        '',
      )
      const button = table(el).find('input[type="image"][name$="$ibImage"]')
      if (!/^\d+\/\d+$/.test(bookPage) || button.length !== 1 || seen.has(bookPage))
        throw Error('Missing or duplicate instrument')
      seen.add(bookPage)
      const [book, page] = bookPage.split('/')
      const row = { date, book, page, pages: Number(clean(button.closest('td').text())), kind: cell(3) }
      check(row)
      items.push({ row, position: button.attr('name') })
    }
    return { result, items }
  }
  return { daily, post, visit, viewer, load }
}
function check(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'book,date,kind,page,pages' ||
    !['D/T', 'MORTGAGE', 'MTG'].includes(row.kind) ||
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
export async function list({ from, to, params = {}, tools, ...extra }) {
 if(Object.keys(extra).length) throw Error('Unexpected selector')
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
      if (seen.has(key)) throw Error('Duplicate instrument in date range')
      seen.add(key)
      rows.push(row)
    }
  }
  return { rows, portal_total: rows.length, listed_count: rows.length, truncated: false, gaps: [] }
}
export async function fetch({ input, params = {}, tools, ...extra }) {
 if(Object.keys(extra).length) throw Error('Unexpected selector')
  if (Object.keys(params).length) throw Error('No additional selectors')
  const day = check(input)
  const { daily, post, load, visit, viewer } = clerk(tools)
  const { result, items } = await daily(day)
  const matches = items.filter(({ row }) => row.book === input.book && row.page === input.page)
  if (matches.length !== 1 || matches[0].row.pages !== input.pages || matches[0].row.kind !== input.kind)
    throw Error('Missing, ambiguous or conflicting instrument')
  const { row: record, position } = matches[0]
  const view = await post(result, { [position + '.x']: '10', [position + '.y']: '10' })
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
    [
      record.kind === 'D/T' ? 'dt' : 'mtg',
      record.book,
      record.page,
      record.pages,
      day.replace(/-/g, ''),
    ].join('-'),
    pdf,
  )
}
