const root = 'https://webselfservice.rivcoacr.org/Web/'
const search = 'DOCSEARCH2111S3'
const docId = /^DOC(?:\d+S\d+|C\d+)$/
const instrument = /^\d{4}-\d{7}$/

function check(response) {
  if (response.status !== 200) throw Error('Recorder HTTP ' + response.status)
  return response.text()
}

function date(iso) {
  const [y, m, d] = iso.split('-')
  return Number(m) + '/' + Number(d) + '/' + y
}

// The public index identifies original trust deeds as type 478. Assignments,
// amendments and releases have separate codes and are not loan originations.
export async function list({ from, to, tools }) {
  const referer = root + 'search/' + search
  const form = check(await tools.http.get(referer))
  if (!form.includes('/Web/searchPost/' + search)) throw Error('Missing recorder search form')
  const headers = { 'X-Requested-With': 'XMLHttpRequest', ajaxRequest: 'true', Referer: referer }
  const response = await tools.http.request({
    method: 'POST',
    url: root + 'searchPost/' + search,
    headers: {
      ...headers,
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    },
    body:
      'field_RecordingDateID_DOT_StartDate=' +
      encodeURIComponent(date(from)) +
      '&field_RecordingDateID_DOT_EndDate=' +
      encodeURIComponent(date(to)) +
      '&field_selfservice_documentTypes-holderInput=478' +
      '&field_selfservice_documentTypes-holderValue=DEED+OF+TRUST' +
      '&field_selfservice_documentTypes-containsInput=Contains+Any&field_selfservice_documentTypes=',
  })
  const result = JSON.parse(check(response))
  const messages = Object.values(result.validationMessages ?? {}).flat()
  if (messages.length && messages.every((m) => /no (?:records|documents|results|matches)/i.test(m)))
    return []
  const pages = Number(result.totalPages)
  if (messages.length || !Number.isInteger(pages) || pages < 0)
    throw Error('Recorder could not complete the search. Try a shorter date range.')
  const records = new Map()
  let portal_total = 0
  for (let page = 1; page <= pages; page++) {
    const url = root + 'searchResults/' + search + '?page=' + page
    const $ = tools.cheerio.load(check(await tools.http.request({ url, method: 'GET', headers })))
    const count = /Showing page (\d+) of (\d+) for ([\d,]+) Total Results/i.exec(
      $.root().text().replace(/\s+/g, ' '),
    )
    if (!count || Number(count[1]) !== page || Number(count[2]) !== pages)
      throw Error('Inconsistent recorder pagination')
    portal_total = Number(count[3].replace(/,/g, ''))
    const hits = $('li.ss-search-row')
    if (!hits.length) throw Error('Missing recorder results page')
    hits.each((_, el) => {
      const document_id = $(el).attr('data-documentid')
      const heading = $(el).find('h1')
      heading.find('span[style*="line-through"]').remove()
      const title = heading.text().replace(/\s+/g, ' ').trim()
      const match = /^(\d{4}-\d{7})\s*[^\w\s]+\s*DEED OF TRUST$/.exec(title)
      if (!match || !docId.test(document_id)) throw Error('Unexpected recorder result')
      if (records.has(match[1])) throw Error('Duplicate instrument across search results')
      records.set(match[1], { request_identifier: match[1], document_id })
    })
  }
  const rows = Array.from(records.values())
  return { rows, portal_total, listed_count: rows.length, truncated: rows.length !== portal_total }
}

export async function fetch({ input, tools }) {
  const { document_id, request_identifier } = input
  if (!docId.test(document_id) || !instrument.test(request_identifier))
    throw Error('Supply the document ID and instrument number from prepare list')
  const response = await tools.http.get(root + 'document/' + document_id + '?search=' + search)
  const $ = tools.cheerio.load(check(response))
  const type = $('#documentIndexingInformation > ul li.ui-li-static').first().text().trim()
  const number = $('#documentPresentation td').first().text().replace(/\s+/g, ' ').trim()
  if (type !== 'DEED OF TRUST' || number !== 'Document Number: ' + request_identifier)
    throw Error('Recorder detail did not match the requested deed of trust')
  await tools.capture.save('instrument', response)
}
