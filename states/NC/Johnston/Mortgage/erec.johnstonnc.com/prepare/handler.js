function day(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date)
    throw Error('Expected a calendar date')
  return date.slice(5,7) + '/' + date.slice(8) + '/' + date.slice(0,4)
}
async function post(tools, url, fields) {
  let response = await tools.http.request({
    method: 'POST', url, headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: Object.entries(fields).map(([k,v]) => k + '=' + encodeURIComponent(v)).join('&'),
  })
  for (let n = 0; n < 4 && response.status === 302; n++) {
    const next = new URL(response.headers.location, url)
    if (next.origin !== 'https://erec.johnstonnc.com' || !next.pathname.startsWith('/recorder/'))
      throw Error('Unexpected register redirect')
    url = next.href
    response = await tools.http.get(url)
  }
  if (response.status !== 200) throw Error('HTTP ' + response.status)
  return response
}
const base = 'https://erec.johnstonnc.com/recorder/'
async function guest(tools) {
  // Public guest disclaimer, including notice of agricultural proximity under NC §106-741.
  const welcome = await tools.http.get(base + 'web/')
  if (!welcome.text().includes('106-741') || !welcome.text().includes('loginPOST.jsp'))
    throw Error('Unexpected guest disclaimer')
  const form = await post(tools, base + 'web/loginPOST.jsp', { guest: 'true', submit: 'I Acknowledge' })
  if (!form.text().includes('docSearchPOST.jsp') || !form.text().includes('DEED OF TRUST'))
    throw Error('Public register unavailable')
  return tools.cheerio.load(form.text())('input[name=docTypeTotal]').attr('value')
}

export async function list({ tools, from, to, params }) {
  day(from)
  day(to)
  if (from > to || Object.keys(params || {}).length) throw Error('Dates only')
  const docTypeTotal = await guest(tools)
  const rows = []
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const date = new Date(t).toISOString().slice(0,10)
    const result = await post(tools, base + 'eagleweb/docSearchPOST.jsp', {
      SEARCH_ORIGIN: 'customSearch.jsp?pageId=DeedRecords',
      RecordingDateIDStart: day(date), RecordingDateIDEnd: day(date), docTypeTotal, __search_select: 'DT',
    })
    const $ = tools.cheerio.load(result.text())
    const found = $('#searchResultsTable > tbody > tr')
    const total = Number(/\*(\d+) results?\b/i.exec($.root().text())?.[1])
    if (total !== found.length) throw Error('Incomplete register list ' + found.length + '/' + total)
    found.each((_, el) => {
      const cols = $(el).children('td')
      const id = /^DEED OF TRUST\s*(\d{10})$/.exec(cols.eq(0).text().trim())?.[1]
      const anchor = cols.eq(2).find('a[oid]').first()
      const node = anchor.attr('oid')
      const ref = /^BOOK: (\d+) PAGE: (\d+)-(\d+)\s+(\d{2}\/\d{2}\/\d{4})/.exec(cols.eq(1).text().trim())
      if (!id || !/^DOC[A-Z0-9]+$/.test(node) || !ref || ref[4] !== day(date) ||
          ![id, ref[2].padStart(4, '0') + '.tif'].some(name =>
            anchor.attr('href') === 'viewAttachment.jsp?docName=' + name + '&id=' + node + '.A0&parent=' + node + '#image') ||
          rows.some(r => r.request_identifier === id)) throw Error('Invalid deed row')
      rows.push({ request_identifier: id, date, node, book: ref[1], page: ref[2], end: ref[3] })
    })
  }
  return rows
}

export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length || Object.keys(input || {}).sort().join() !== 'book,date,end,node,page,request_identifier')
    throw Error('Expected one original register row')
  const { request_identifier: id, date, node, book, page, end } = input
  day(date)
  if (!Object.values(input).every(x => typeof x === 'string') || !/^\d{10}$/.test(id) ||
      !id.startsWith(date.slice(0,4)) || !/^DOC[A-Z0-9]+$/.test(node) ||
      ![book,page,end].every(x => /^[1-9]\d{0,5}$/.test(x)) || +end < +page)
    throw Error('Invalid deed identifiers')
  await guest(tools)
  const pdf = await tools.http.get(base + 'eagleweb/downloads/' + id + '.pdf?id=' + node + '.A0&parent=' + node)
  if (pdf.status !== 200 || pdf.body.subarray(0,5).toString() !== '%PDF-') throw Error('Original scan unavailable')
  // Compare all stamped fields with the list during offline OCR.
  await tools.capture.save('instrument-' + date + '-' + book + '-' + page + '-' + end, pdf)
}
