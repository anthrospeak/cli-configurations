const host = 'https://shelbycountyal-web.tylerhost.net'
const root = host + '/web/'
const search = 'DOCSEARCH72S1'
const calendar = d => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d) &&
  new Date(d).toISOString().slice(0, 10) === d
const us = d => d.slice(5, 7) + '/' + d.slice(8) + '/' + d.slice(0, 4)
const clean = s => s.replace(/\s+/g, ' ').trim()
const doc = /^DOC(?:\d+S\d+|C\d+)$/

async function request(tools, path, body, json = false) {
  if (!/^[a-zA-Z0-9/_?.=&-]+$/.test(path) || path.includes('..')) throw Error('Unexpected clerk path')
  const headers = { 'X-Requested-With': 'XMLHttpRequest', ajaxRequest: 'true' }
  if (json) headers.accept = 'application/json'
  if (body !== undefined) headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
  const response = await tools.http.request({ url: root + path, headers,
    ...(body === undefined ? { method: 'GET' } : { method: 'POST', body }) })
  if (response.status !== 200) throw Error('Clerk HTTP ' + response.status)
  if (!path.startsWith('document/servepdf/') && /<[^>]+class=["'][^"']*g-recaptcha|hcaptcha\.com|cf-turnstile|verify you are human|payment required|access denied/i.test(response.text()))
    throw Error('Clerk requires operator review')
  return response
}

async function begin(tools, params) {
  if (Object.keys(params ?? {}).join() !== 'disclaimerApproved' || params.disclaimerApproved !== true)
    throw Error('Review and approve the Shelby County AL public record disclaimer first')
  const terms = (await request(tools, 'user/disclaimer')).text()
  if (!terms.includes('submitDisclaimerAccept') || !terms.includes('indemnify and hold harmless') ||
      !terms.includes('improperly selling') || !terms.includes('Shelby County AL')) throw Error('Review changed clerk disclaimer')
  if ((await request(tools, 'user/disclaimer', '', true)).json() !== true)
    throw Error('Clerk disclaimer was not accepted')
}

function identity(id, instrument, date) {
  if (typeof id !== 'string' || !doc.test(id) || id !== 'DOCC' + instrument || typeof instrument !== 'string' ||
      !/^\d{17}$/.test(instrument) || !calendar(date)) throw Error('Invalid clerk record')
  return { document_id: id, instrument_number: instrument, recording_date: date,
    request_identifier: 'shelby-or:' + instrument }
}

export async function list({ from, to, params, tools, ...extra }) {
  if (Object.keys(extra).length) throw Error('Unexpected selectors')
  if (!calendar(from) || !calendar(to) || from > to) throw Error('Invalid recording dates')
  await begin(tools, params)
  const $ = tools.cheerio.load((await request(tools, 'search/' + search)).text())
  const form = $('form[action="/web/searchPost/' + search + '"]')
  if (form.length !== 1 || !form.find('[name="field_RecordingDateID_DOT_StartDate"]').length ||
      !form.find('[name="field_RecordingDateID_DOT_EndDate"]').length) throw Error('Missing clerk search form')
  const fields = form.serializeArray().map(({ name, value }) => [name,
    name === 'field_RecordingDateID_DOT_StartDate' ? us(from) :
    name === 'field_RecordingDateID_DOT_EndDate' ? us(to) : value])
  const body = fields.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&')
  const result = (await request(tools, 'searchPost/' + search, body, true)).json()
  const messages = Object.values(result.validationMessages ?? {}).flat()
  if (messages.length && !result.totalPages &&
      messages.every(m => /^no (?:records|results|documents)(?: found)?\.?$/i.test(m))) return []
  const pages = result.totalPages
  if (messages.length || !Number.isSafeInteger(pages) || pages < 0 || pages > 1000 ||
      (pages && result.currentPage !== 1)) throw Error('Invalid clerk result count')
  const rows = []
  const seen = new Set()
  let examined = 0, total = 0
  for (let page = 1; page <= pages; page++) {
    const dom = tools.cheerio.load((await request(tools, 'searchResults/' + search + '?page=' + page)).text())
    const text = clean(dom.root().text())
    const count = text.match(/Showing page (\d+) of (\d+) for ([\d,]+) Total Results/i)
    const size = Number(count?.[3].replace(/,/g, ''))
    if (!count || +count[1] !== page || +count[2] !== pages || !size || (page > 1 && size !== total) ||
        /(?:limited to|maximum of|more than|first) [\d,]+ (?:results|records|documents)/i.test(text))
      throw Error('Truncated clerk search, narrow the date range')
    total = size
    for (const el of dom('li.ss-search-row').toArray()) {
      const id = dom(el).attr('data-documentid')
      examined++
      const title = clean(dom(el).find('h1').text())
      if (!/^[0-9]+ [•\u0095] .+/.test(title)) throw Error('Unexpected document title')
      if (!/ [•\u0095] MORTGAGE$/.test(title)) continue
      const m = clean(dom(el).text()).match(/^(?:M )?(\d{17}) [•\u0095] MORTGAGE Recording Date (\d\d)\/(\d\d)\/(\d{4}) /)
      if (!m || seen.has(id) || seen.has(m[1]) ||
          dom(el).attr('data-href') !== '/web/document/' + id + '?search=' + search)
        throw Error('Ambiguous mortgage search result')
      const date = [m[4], m[2], m[3]].join('-')
      if (date < from || date > to) throw Error('Clerk returned an unrelated date')
      seen.add(id)
      seen.add(m[1])
      rows.push(identity(id, m[1], date))
    }
  }
  if (examined !== total) throw Error('Incomplete mortgage search')
  return { rows, portal_total: examined, listed_count: rows.length, truncated: false, gaps: [] }
}

export async function fetch({ input, params, tools, ...extra }) {
  if (Object.keys(extra).length) throw Error('Unexpected selectors')
  const { document_id: id, instrument_number: instrument, recording_date: date } = input
  const expected = identity(id, instrument, date)
  if (Object.keys(input).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => input[k] !== expected[k])) throw Error('Expected unchanged clerk list row')
  await begin(tools, params)
  const detail = await request(tools, 'document/' + id + '?search=' + search)
  const html = detail.text()
  const $ = tools.cheerio.load(html)
  const visible = clean($('body').text())
  if (!visible.includes('Document Type MORTGAGE Recording Information') ||
      !visible.includes('Document Number: ' + instrument + ' Recording Date: ' + us(date) + ' ') ||
      /jsessionid=|access_token|auth_token|__RequestVerificationToken|csrf|sessionid=/i.test(html))
    throw Error('Clerk detail does not confirm this recording')
  const viewer = $('#primaryPdfViewerDiv')
  const base = '/web/document-image-pdfjs/' + id
  if (viewer.length !== 1 || viewer.attr('data-pdf-base-url') !== base ||
      viewer.attr('data-query-id') !== '' || viewer.attr('data-image-name') !== instrument ||
      viewer.attr('data-index') !== '1' || viewer.attr('data-allow-download') !== 'true')
    throw Error('Free original scan unavailable')
  const route = base.slice('/web/'.length) + '/' + instrument + '.pdf?allowDownload=true&index=1'
  let frame = 'Processing'
  for (let n = 0; n < 6 && frame.trim() === 'Processing'; n++) {
    if (n) await new Promise(resolve => setTimeout(resolve, n * 500))
    frame = (await request(tools, route)).text()
  }
  const file = tools.cheerio.load(frame)('iframe.ss-pdfjs-lviewer').attr('src')?.split('?file=')[1]
  const path = '/web/document/servepdf/SCALED-' + id + '.1.pdf/' + instrument + '.pdf'
  if (file !== path + '?index=1&allowDownload=true&allowPrint=true') throw Error('Missing public download')
  const pdf = await request(tools, path.slice('/web/'.length) + '?index=1&allowDownload=true&allowPrint=true')
  if (pdf.body.subarray(0, 5).toString() !== '%PDF-' || !pdf.body.subarray(-1024).toString().trimEnd().endsWith('%%EOF'))
    throw Error('Missing recorded PDF')
  await tools.capture.save('detail', detail)
  await tools.capture.save('document', pdf)
}
