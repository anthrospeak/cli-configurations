// Each approved session searches the clerk's security-deed index. List returns selectors only.
// Fetch repeats the search and saves the clerk's single-record detail page and up to four lossless page images.
import { createHash } from 'node:crypto'

const root = 'https://superiorcourtclerk.cobbcounty.gov/LandmarkWeb'
const resultsPath = '/Search/GetSearchResults'
const searchPath = '/search/index?theme=.blue&section=searchCriteriaDocuments&quickSearchSelection='
const approval = 'Cobb requires params.disclaimerApproved === true'

/** Form-encode fields as a browser does; the CLI's engine has no URLSearchParams. @param {Record<string,string>} fields */
function formBody(fields) {
  /** @param {string} s */
  const encode = (s) =>
    encodeURIComponent(s)
      .replace(/%20/g, '+')
      .replace(/[!'()~]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  return Object.entries(fields)
    .map(([k, v]) => encode(k) + '=' + encode(v))
    .join('&')
}

/** A fresh node-style session over the CLI's tools. @param {CliTools} tools @returns {Tools} */
function session(tools) {
  return /** @type {Tools} */ (/** @type {unknown} */ ({ ...tools, session: {} }))
}

/** @param {Tools} tools @param {string} path @param {Record<string,string>} [fields] */
async function request(tools, path, fields) {
  return (await reply(tools, path, fields)).body
}

/** @param {Tools} tools @param {string} path @param {Record<string,string>} [fields] @returns {Promise<CliReply>} */
async function reply(tools, path, fields) {
  const response = await tools.http.request({
    url: root + path,
    ...(fields
      ? {
          method: /** @type {const} */ ('POST'),
          body: formBody(fields),
          headers: {
            'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'x-requested-with': 'XMLHttpRequest',
          },
        }
      : path.startsWith('/Document/DocumentImageCarouselImage2?')
        ? { headers: { 'x-requested-with': 'XMLHttpRequest' } }
        : {}),
  })
  if (response.status !== 200) throw Error('Cobb HTTP ' + response.status)
  const sample = response.body.subarray(0, 65536).toString()
  if (
    path !== '/' &&
    (/session (?:has )?expired|accept (?:the )?disclaimer/i.test(sample) ||
      (path !== searchPath && /id=["']idAcceptYes/i.test(sample)) ||
      (path !== searchPath && sample.length < 3000 && /disclaimer/i.test(sample)))
  ) {
    tools.session.cobbAccepted = false
    throw Error('Cobb disclaimer session expired')
  }
  if (
    /captcha|cf-turnstile|challenges\.cloudflare|data-sitekey|not a robot|verify (?:that )?you are (?:a )?human|access denied|(?:must|please)\s+(?:log\s*(?:in|on)|sign\s*in)|(?:login|payment|subscription|purchase) (?:is )?required|purchase (?:this|the) (?:document|image)|add(?:ed)? to (?:your )?cart to view|pay to (?:view|download)/i.test(
      sample,
    )
  )
    throw Error('Cobb requires operator review')
  return response
}

/** @param {Context} input */
async function open({ params, tools }) {
  if (params?.disclaimerApproved !== true) throw Error(approval)
  if (Object.keys(params).some((k) => k !== 'disclaimerApproved'))
    throw Error('Unexpected Cobb parameters')
  if (tools.session.cobbAccepted) return
  const $ = tools.cheerio.load(await request(tools, '/'))
  // Only the reviewed clerk notice is covered by the explicit approval.
  const notice = $('#disclaimer .modal-body').text().replace(/\s+/g, ' ').trim()
  if (
    createHash('sha256').update(notice).digest('hex') !==
    '9031e123c2e1a7de19eb23ac82a768e17c876b34bd04fcffd93485e615e8f206'
  )
    throw Error('Changed Cobb disclaimer. Review required before acceptance')
  const button = $('#disclaimer #idAcceptYes')
  if (
    button.length !== 1 ||
    button.text().trim() !== 'Accept' ||
    button.attr('onclick') !== 'SetDisclaimer();'
  )
    throw Error('Unexpected Cobb disclaimer')
  await request(tools, '/Search/SetDisclaimer', {})
  const form = tools.cheerio.load(await request(tools, searchPath))
  if (
    form('#idAcceptYes')
      .toArray()
      .some((el) => !form(el).closest('#disclaimer.modal.hide').length)
  )
    throw Error('Cobb disclaimer still active')
  const selected = form('input.selectDocument-DocumentType').filter((_, el) => {
    const label = form(el).next('input[type=hidden]').get(0)?.nextSibling
    return label?.type === 'text' && label.data.trim() === 'SECURITY DEED'
  })
  const doctype = selected.attr('value')
  const cap = Math.max(
    ...form('#numberOfRecords-DocumentType option')
      .map((_, el) => Number(form(el).val()))
      .get()
      .filter(Number.isSafeInteger),
  )
  if (selected.length !== 1 || !doctype || !/^\d+$/.test(doctype) || !(cap > 0))
    throw Error('Unexpected Cobb search form')
  tools.session.cobbForm = { doctype, cap }
  tools.session.cobbAccepted = true
}

function validDate(date) {
  return (
    typeof date === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date
  )
}

export async function fetch({ params, tools: cli, input: row }) {
  if (Object.keys(params ?? {}).some((k) => k !== 'disclaimerApproved'))
    throw Error('Only the operator consent flag is accepted')
  if (!cli.capture) throw Error('fetch needs the CLI capture tools')
  const tools = session(cli)
  const docId = row?.source?.docId
  if (params?.disclaimerApproved !== true) throw Error(approval)
  if (
    !row ||
    Object.keys(row).some(
      (key) =>
        ![
          'state',
          'county',
          'docType',
          'requestIdentifier',
          'instrumentNumber',
          'recordDate',
          'source',
        ].includes(key),
    ) ||
    row.state !== 'GA' ||
    row.county !== 'cobb' ||
    row.docType !== 'SECURITY DEED' ||
    typeof row.instrumentNumber !== 'string' ||
    !validInstrument(row.instrumentNumber) ||
    row.requestIdentifier !== 'cobb-or:' + row.instrumentNumber ||
    row.source?.vendor !== 'landmark' ||
    Object.keys(row.source).some((key) => !['vendor', 'docId'].includes(key)) ||
    !validDate(row.recordDate) ||
    typeof docId !== 'string' ||
    !/^\d+$/.test(docId)
  )
    throw Error('missing: Invalid Cobb security deed')
  /** @type {CliReply[]} */
  const pages = []
  const date = row.recordDate
  const { match, truncated } = await search({
    params,
    tools,
    window: { from: date, to: date },
    docId,
  })
  if (
    truncated ||
    !match ||
    match.selector.instrumentNumber !== row.instrumentNumber ||
    match.selector.recordDate !== date ||
    !match.rowNum
  )
    throw Error('Cobb search did not match a unique viewer row')
  const viewer = await reply(tools, '/Document/Index', {
    id: match.selector.source.docId,
    row: match.rowNum,
    time: new Date().toString(),
    navigationType: '',
  })
  const text = viewer.body.toString()
  const record = readRecord(tools.cheerio.load(text), text, docId, match.rowNum)
  if (record.instrumentNumber !== row.instrumentNumber || record.recordDate !== date)
    throw Error('Cobb detail does not match the selected record')
  const { count } = record
  const carousel = (
    await request(
      tools,
      '/Document/DocumentImageCarouselImage2?documentId=' +
        docId +
        '&time=' +
        encodeURIComponent(new Date().toString()),
    )
  ).toString()
  const path = /["'](?:\/LandmarkWeb)?(\/Document\/GetDocumentImage\/?\?[^"']+)["']/i
    .exec(carousel)?.[1]
    .replaceAll('&amp;', '&')
  if (!path) throw Error('Missing Cobb image URL')
  const image = new URL(root + path)
  const query = new URL(image.href.toLowerCase()).searchParams
  if (
    image.hash ||
    /(?:token|session|cookie|passw|api[-_]?key|auth)/i.test(image.search) ||
    query.getAll('documentid').join() !== docId ||
    query.getAll('pagenum').join() !== '1' ||
    !/[?&]pageNum=1(?:&|$)/.test(path)
  )
    throw Error('Stale Cobb image link')
  for (let p = 1; p <= Math.min(4, count); p++) {
    const page = await reply(tools, path.replace(/([?&]pageNum=)1(?=&|$)/, '$1' + p))
    // A whole PNG: its signature and its final IEND chunk.
    if (
      page.body.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      page.body.subarray(-12).toString('hex') !== '0000000049454e44ae426082'
    )
      throw Error('Incomplete Cobb page')
    pages.push(page)
  }
  // Preserve the clerk's exact detail page. The search grid includes unrelated records.
  await cli.capture.save('index-record', viewer)
  // PNG isn't a lexicon source_document MIME type. A data URI preserves every source byte
  // and the individual page request, without claiming the viewer served a generated PDF.
  for (const [i, page] of pages.entries())
    await saveText(cli.capture, 'page-' + (i + 1), page, 'data:image/png;base64,' + page.encoded)
}

// The navigation payload identifies the record and the row of the repeated search.
// Validate both before trusting the page count or any of the clerk's fields.
function readRecord($, text, docId, rowNum) {
  const navigation = [...text.matchAll(/\bdata:\s*\{\s*id:\s*"(\d+)",\s*row:\s*"(\d+)",\s*time:/g)]
  if (navigation.length !== 1 || navigation[0][1] !== docId || navigation[0][2] !== rowNum)
    throw Error('Cobb viewer identity mismatch')
  const values = (label) => {
    const field = $('td.boldTD').filter(
      (_, td) => $(td).text().replace(/\s+/g, ' ').trim() === label,
    )
    if (field.length > 1) throw Error('Duplicate Cobb detail field')
    return (field.next('td').html() ?? '')
      .split(/<br\s*\/?>/i)
      .map((part) => $('<div>').html(part).text().replace(/\s+/g, ' ').trim())
      .filter(Boolean)
  }
  const value = (label) => {
    const parts = values(label)
    if (parts.length > 1) throw Error('Ambiguous Cobb detail field')
    return parts[0] ?? ''
  }
  const citation = value('Book/Page')
  const bookPage = /^(?:DE\s+)?(\d+)\s*\/\s*(\d+)$/.exec(citation)
  const [, book, page] = bookPage ?? []
  if (citation && (!bookPage || !/[1-9]/.test(book) || !/[1-9]/.test(page)))
    throw Error('Invalid Cobb book/page')
  const instrumentNumber = value('Instrument #') || (bookPage ? book + '-' + page : '')
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(value('Record Date'))
  const recordDate = date && [date[3], date[1].padStart(2, '0'), date[2].padStart(2, '0')].join('-')
  if (
    value('Doc Type') !== 'SECURITY DEED' ||
    !recordDate ||
    !Number.isFinite(Date.parse(recordDate)) ||
    new Date(recordDate).toISOString().slice(0, 10) !== recordDate ||
    !/^[A-Z0-9][A-Z0-9._-]*$/i.test(instrumentNumber) ||
    !/[1-9]/.test(instrumentNumber)
  )
    throw Error('Invalid Cobb security-deed detail')
  const counts = [...text.matchAll(/var\s+imageCount\s*=\s*(\d+)\s*;/g)]
  const count = Number(counts[0]?.[1])
  if (
    counts.length !== 1 ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 1000 ||
    value('Number of Pages') !== String(count)
  )
    throw Error('Invalid Cobb image count')
  return {
    instrumentNumber,
    recordDate,
    book,
    page,
    count,
    grantors: values('Grantor'),
    legal: values('Doc. Legals'),
    maturity: value('Maturity Date'),
  }
}

async function saveText(capture, name, response, text) {
  const body = Buffer.from(text)
  await capture.save(name, { ...response, body, encoded: base64(body), type: 'text/plain' })
}

/** @param {string} iso */
function usDate(iso) {
  const [year, month, day] = iso.split('-')
  return [month, day, year].join('/')
}

function validInstrument(value) {
  return /^[A-Z0-9][A-Z0-9._-]*$/i.test(value) && /[1-9]/.test(value)
}

function indexRow(tools, raw) {
  const id = /^doc_(\d+)(?:_(\d+))?$/.exec(raw.DT_RowId)
  if (!id || !id[2] || raw[24] !== 'hidden_' + id[1]) throw Error('Unknown Cobb result layout')
  const value = (n) => {
    const cell = String(raw[n] ?? '').replace(/^(nobreak_|hidden_|legalfield_|unclickable_)/i, '')
    if (/nameSeperator/i.test(cell)) throw Error('Ambiguous Cobb index field')
    return tools.cheerio.load(cell, null, false).text().trim()
  }
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(value(7))
  if (!date || value(8) !== 'SECURITY DEED') throw Error('Unexpected Cobb record')
  const recordDate = [date[3], date[1].padStart(2, '0'), date[2].padStart(2, '0')].join('-')
  if (!validDate(recordDate)) throw Error('Invalid Cobb recording date')
  // Cobb's older deeds are indexed by deed book and page. A viewer ID is never an instrument.
  const book = value(10),
    page = value(11)
  const instrumentNumber =
    value(12) ||
    (/^\d+$/.test(book) && /^\d+$/.test(page) && /[1-9]/.test(book) && /[1-9]/.test(page)
      ? book + '-' + page
      : '')
  if (!validInstrument(instrumentNumber)) throw Error('Missing Cobb recording identifier')
  return {
    rowNum: id[2],
    selector: {
      county: 'cobb',
      state: 'GA',
      docType: 'SECURITY DEED',
      requestIdentifier: 'cobb-or:' + instrumentNumber,
      instrumentNumber,
      recordDate,
      source: { vendor: 'landmark', docId: id[1] },
    },
  }
}

/** @param {CliListInput} input */
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).some((k) => k !== 'disclaimerApproved'))
    throw Error('Only the operator consent flag is accepted')
  return search({ params, tools: session(tools), window: { from, to } })
}

/** @param {ListInput} input */
async function search({ params, tools, window, docTypes, docId }) {
  if (!validDate(window.from) || !validDate(window.to) || window.from > window.to)
    throw Error('Invalid Cobb search range')
  let match
  if (docTypes?.length && docTypes.join() !== 'SECURITY DEED')
    throw Error('Cobb only supports SECURITY DEED')
  await open({ params, tools })
  if (!tools.session.cobbForm) throw Error('Cobb search form unavailable')
  const { doctype, cap } = tools.session.cobbForm
  await request(tools, '/Search/DocumentTypeSearch', {
    doctype,
    beginDate: usDate(window.from),
    endDate: usDate(window.to),
    recordCount: String(cap),
    exclude: 'false',
    ReturnIndexGroups: 'false',
    townName: '',
    mobileHomesOnly: 'false',
  })
  const length = Math.min(500, cap)
  const rows = []
  let portalTotal = null
  for (let draw = 1; ; draw++) {
    /** @type {Record<string, string>} */
    const query = {
      draw: String(draw),
      start: String(rows.length),
      length: String(length),
      'search[value]': '',
      'search[regex]': 'false',
    }
    const response = await reply(tools, resultsPath, query)
    const grid = JSON.parse(response.body.toString())
    /** @type {Record<string,string>[]} */
    const data = grid.data ?? grid.aaData
    const total = grid.recordsTotal ?? grid.iTotalRecords
    if (
      !Array.isArray(data) ||
      !/^\d+$/.test(String(total)) ||
      !Number.isSafeInteger(Number(total)) ||
      (portalTotal != null && portalTotal !== Number(total))
    )
      throw Error('Invalid Cobb results')
    portalTotal = Number(total)
    for (const raw of data) {
      const item = indexRow(tools, raw)
      if (docId && item.selector.source.docId === docId) match = item
      rows.push(item.selector)
    }
    if (data.length !== length || rows.length >= Math.min(cap, portalTotal)) break
  }
  if (
    rows.some((r) => r.recordDate < window.from || r.recordDate > window.to) ||
    new Set(rows.map((r) => r.source.docId)).size !== rows.length ||
    new Set(rows.map((r) => r.requestIdentifier)).size !== rows.length
  )
    throw Error('Stale or duplicate Cobb records')
  const truncated = rows.length !== portalTotal || portalTotal >= cap
  return { rows, portalTotal, truncated, match }
}

/** The CLI's Buffer cannot encode base64. @param {Uint8Array} bytes */
function base64(bytes) {
  const digits = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let text = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    text += digits[n >> 18] + digits[(n >> 12) & 63] + digits[(n >> 6) & 63] + digits[n & 63]
  }
  const padding = (3 - (bytes.length % 3)) % 3
  return text.slice(0, text.length - padding) + '='.repeat(padding)
}
