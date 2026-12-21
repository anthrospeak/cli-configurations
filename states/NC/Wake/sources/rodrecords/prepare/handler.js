/** @typedef {{state:string,county:string,docType:string,docTypeCode:string,book:string|null,page:string|null,recordDate:string,instrumentNumber:string,requestIdentifier:string,request_identifier:string,source:{docId:string,key:string,vendor:string}}} WakeRow */
/** @typedef {(CliParams & {disclaimerApproved?:boolean}) | undefined} WakeParams */
/** @typedef {(url:string)=>Promise<CliReply|null>} Get */
/** @typedef {[string,string][]} Fields */
// An elephant-cli `prepare` workflow (CLI 2.5.0+ over HTTP; 2.6.0+ and a browser passed with
// --cdp-url when a browser is attached). Wake County Register of Deeds on Tyler
// Self-Service. `list` searches a date range, `fetch` rechecks the listing and saves the
// actual document detail page and free recorded PDF. Each CLI call is its own session.
const root = 'https://rodrecords.wake.gov'
const search = 'DOCSEARCH341S2'
const types = new Map([
  ['DT', 'DEED OF TRUST'],
  ['MTG', 'MORTGAGE'],
])
const documentId = /^DOC(?:\d+S\d+|C\d+)$/

// The Wake disclaimer is human-gated. Never submit or attempt to refresh it. The message names
// the operator so the caller pauses the site instead of retrying.
/** @returns {never} */
function stop() {
  throw Error('Wake requires operator review')
}

/** @param {WakeParams} params */
function open(params) {
  if (params?.disclaimerApproved !== true) throw Error('Wake requires disclaimerApproved')
}

/** @param {CliBrowserTools} tools @returns {CliPage} */
function browser(tools) {
  if (!tools.page) throw Error('Wake needs a browser: pass --cdp-url')
  return tools.page
}

/** Decode bytes one per character; the CLI's Buffer has no latin1. @param {Uint8Array} bytes */
export function latin1(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return text
}

/** Form-encode fields in order as a browser does; the CLI has no URLSearchParams. @param {Fields} fields */
function formBody(fields) {
  /** @param {string} s */
  const encode = (s) =>
    encodeURIComponent(s)
      .replace(/%20/g, '+')
      .replace(/[!'()~]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  return fields.map(([k, v]) => encode(k) + '=' + encode(v)).join('&')
}

/** @param {Fields} fields @param {string} key */
function drop(fields, key) {
  return fields.filter(([k]) => k !== key)
}

/** @param {string} url */
function allowed(url) {
  const target = new URL(url)
  return !(
    target.origin !== root ||
    target.username ||
    target.password ||
    target.hash ||
    !target.pathname.startsWith('/web/') ||
    /^\/web\/user\//i.test(target.pathname)
  )
}

/** @param {string} url @param {Get} send @returns {Promise<CliReply>} */
async function request(url, send) {
  if (!allowed(url)) stop()
  // tools.page.fetch fails on any redirect (Chrome: "Failed to fetch"), which on Tyler means the
  // disclaimer or session is gone. Treat it as the old redirect stop rather than retrying.
  const reply = await send(url).catch((error) => {
    if (
      error instanceof Error &&
      /challenge|restricted access|redirect|failed to fetch|networkerror/i.test(error.message)
    )
      stop()
    throw error
  })
  if (!reply) throw Error('Wake request failed')
  // A navigation follows redirects, so check where it ended.
  if (reply.url && !allowed(reply.url)) stop()
  if (
    (reply.status >= 300 && reply.status < 400) ||
    [401, 402, 403, 407].includes(reply.status) ||
    reply.headers?.['cf-mitigated'] === 'challenge' ||
    /submitDisclaimerAccept|captcha|cf-turnstile|verify (?:that )?you are (?:a )?human|access\s+denied|(?:payment|purchase|subscription|sign in|login) required|pay to (?:view|download)|purchase (?:this |the )?document|type=["']password/i.test(
      reply.body.subarray(0, 65536).toString(),
    )
  )
    stop()
  if (reply.status !== 200) throw Error('Wake request failed')
  return reply
}

/** @param {Buffer} bytes */
function isPdf(bytes) {
  return (
    bytes.subarray(0, 5).toString() === '%PDF-' &&
    latin1(bytes.subarray(-1024)).trimEnd().endsWith('%%EOF')
  )
}

/**
 * Saves the document detail response and free PDF. Throws on any failure: "missing: ..."
 * for a row that cannot name a document, "operator" when a human gate appears, anything else
 * is worth retrying.
 * @param {CliFetchInput<WakeRow> & {tools: CliBrowserTools, params?: WakeParams}} input
 */
export async function fetch({ input: row, params, tools }) {
  if (Object.keys(params ?? {}).some(k => k !== 'disclaimerApproved')) throw Error('Only the operator consent flag is accepted')
  open(params)
  if (!tools.capture) throw Error('fetch needs the CLI capture tools')
  const idOnFile = row.source?.docId
  if (
    row.schemaVersion !== 'elephant.mortgage-index.v1' ||
    row.county !== 'wake' ||
    Object.keys(row).some((key) => ![
      'schemaVersion', 'state', 'county', 'recordDate', 'instrumentNumber', 'requestIdentifier',
      'request_identifier', 'book', 'page', 'docType', 'docTypeCode', 'grantors', 'grantees',
      'legalDescriptions', 'source',
    ].includes(key)) ||
    Object.keys(row.source ?? {}).some((k) => !['vendor','key','docId','capturedAt'].includes(k)) ||
    row.state !== 'NC' ||
    typeof row.instrumentNumber !== 'string' ||
    !/^(?:\d{4,}|\d+-\d+)$/.test(row.instrumentNumber) ||
    !validDate(row.recordDate) ||
    row.request_identifier !== row.requestIdentifier ||
    row.source?.record !== undefined ||
    ['address', 'parcel', 'property', 'parcel_id', 'notice', 'collateral'].some((k) => k in row) ||
    row.requestIdentifier !== 'wake-or:' + row.instrumentNumber ||
    !types.has(row.docTypeCode) ||
    types.get(row.docTypeCode) !== row.docType ||
    typeof idOnFile !== 'string' ||
    !documentId.test(idOnFile) ||
    row.source.vendor !== 'tyler-selfservice' ||
    row.source.key !== 'doc:' + idOnFile
  )
    throw Error('missing: Invalid Wake identity')
  // Select by listed day and Tyler ID. Only a new portal response may become evidence.
  const page = tools.page ? browser(tools) : undefined
  const day = { from: row.recordDate, to: row.recordDate }
  const found = await searchWindow(tools, day, [row.docTypeCode], page)
  const selected = found.rows.find((r) => r.source.docId === idOnFile)
  if (
    !selected ||
    found.truncated ||
    selected.instrumentNumber !== row.instrumentNumber ||
    selected.recordDate !== row.recordDate ||
    selected.book !== row.book ||
    selected.page !== row.page ||
    selected.docType !== row.docType ||
    ['grantors', 'grantees', 'legalDescriptions'].some(
      (key) => JSON.stringify(selected[key]) !== JSON.stringify(row[key]),
    )
  )
    throw Error('missing: Wake listing does not confirm the requested recording')
  const sourceUrl = root + '/web/document/' + selected.source.docId + '?search=' + search
  /** @type {Get} */
  const get = (url) => tools.http.request({ url })
  let foundCopy
  if (page) {
    foundCopy = await download(
      tools,
      sourceUrl,
      (url) => page.goto(url),
      (url) => page.fetch(url),
    )
  } else foundCopy = await download(tools, sourceUrl, get, get)
  const { pdf, record } = foundCopy
  if (!pdf || !isPdf(pdf.body)) throw Error('Expected Wake PDF')
  await tools.capture.save('index-record', record)
  await tools.capture.save('document-' + selected.source.docId.toLowerCase(), pdf)
}

/** @param {CliBrowserTools} tools @param {string} sourceUrl @param {Get} navigate @param {Get} get */
async function download(tools, sourceUrl, navigate, get) {
  const response = await request(sourceUrl, navigate)
  if (response.url !== sourceUrl) stop()
  const $ = tools.cheerio.load(response.body.toString())
  const detail = $('[data-pdf-base-url][data-image-name]')
  const base = detail.attr('data-pdf-base-url')
  const name = detail.attr('data-image-name')
  const id = detail.attr('data-query-id')
  const index = detail.attr('data-index') ?? ''
  if (!base || !name || detail.length !== 1 || detail.attr('data-allow-download') !== 'true') stop()
  const viewer = new URL(
    base +
      (id ? '/' + encodeURIComponent(id) : '') +
      '/' +
      encodeURIComponent(name) +
      '.pdf?' +
      formBody([
        ['allowDownload', 'true'],
        ['index', index],
      ]),
    root,
  )
  let html = 'Processing'
  for (let i = 0; i < 6 && html.trim() === 'Processing'; i++)
    html = (await request(viewer.href, get)).body.toString()
  const view = tools.cheerio.load(html)
  const tag = view('object[data], iframe[src], embed[src], a[href*=".pdf"], [file]').first()
  const path = tag.attr('data') ?? tag.attr('src') ?? tag.attr('href') ?? tag.attr('file')
  if (!path) throw Error('Missing Wake PDF path')
  const href = new URL(path, viewer)
  const pdf = new URL(href.searchParams.get('file') ?? href.href, viewer)
  if (href.origin !== root || !pdf.pathname.toLowerCase().endsWith('.pdf')) stop()
  return { record: response, pdf: await request(pdf.href, get) }
}

/** @param {string} iso */
function validDate(iso) {
  return (
    typeof iso === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(iso) &&
    Number.isFinite(Date.parse(iso)) &&
    new Date(iso).toISOString().slice(0, 10) === iso
  )
}

/** @param {string} iso */
function usDate(iso) {
  const [year, month, day] = iso.split('-')
  return [month, day, year].join('/')
}

/** @param {CliListInput & {tools: CliBrowserTools, params?: WakeParams}} input */
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).some(k => k !== 'disclaimerApproved')) throw Error('Only the operator consent flag is accepted')
  open(params)
  if (!validDate(from) || !validDate(to) || from > to) throw Error('Invalid Wake search dates')
  const codes = [...types.keys()]
  if (codes.some((code) => !types.has(code))) throw Error('Invalid Wake document type')
  const window = { from, to }
  if (tools.page) return searchWindow(tools, window, codes, browser(tools))
  return searchWindow(tools, window, codes)
}

/** @param {CliBrowserTools} tools @param {{from:string,to:string}} window @param {string[]} codes @param {CliPage} [page] */
async function searchWindow(tools, window, codes, page) {
  const base = root + '/web/search'
  const formUrl = base + '/' + search
  const postUrl = base + 'Post/' + search
  const $ = tools.cheerio.load(
    (
      await request(formUrl, (url) => (page ? page.goto(url) : tools.http.request({ url })))
    ).body.toString(),
  )
  const form = $('form[action]').filter(
    (_, el) => new URL($(el).attr('action') ?? '', formUrl).href === postUrl,
  )
  /** @type {Fields} */
  let data = form.serializeArray().map(({ name, value }) => [name, value])
  const start = data.map(([k]) => k).find((k) => /Rec\w*Date\w*_DOT_StartDate$/i.test(k))
  const end = start?.replace(/StartDate$/i, 'EndDate')
  const field = form
    .find('input[id]')
    .toArray()
    .map((el) => $(el).attr('id'))
    .find((id) => id && /doc\w*type|instrumentType/i.test(id) && !id.includes('-'))
  if (form.length !== 1 || !start || !end || !data.some(([k]) => k === end) || !field)
    throw Error('Unrecognized Wake form')
  // Tyler serializes the ordinary fields before the dates and selected types.
  data = drop(drop(data, start), end)
  data.push([start, usDate(window.from)], [end, usDate(window.to)])
  data = drop(drop(data, field + '-holderInput'), field + '-holderValue')
  for (const code of codes)
    data.push([field + '-holderInput', code], [field + '-holderValue', types.get(code) ?? ''])
  const contains = data.findIndex(([k]) => k === field + '-containsInput')
  if (contains >= 0) {
    data = data.filter(([k], i) => i <= contains || k !== field + '-containsInput')
    data[contains] = [field + '-containsInput', 'Contains Any']
  }
  const body = formBody(data)
  const headers = { 'x-requested-with': 'XMLHttpRequest' }
  // Without this the search answers with an HTML error page.
  const accept = 'application/json, text/javascript, */*; q=0.01'
  const result = JSON.parse(
    (
      await request(postUrl, (url) =>
        page
          ? page.fetch(url, { method: 'POST', body, headers: { ...headers, accept } })
          : tools.http.request({
              url,
              method: 'POST',
              body,
              headers: {
                ...headers,
                accept,
                'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
              },
            }),
      )
    ).body.toString(),
  )
  const messages = Object.values(result.validationMessages ?? {}).flat()
  if (
    messages.length &&
    [undefined, 0, '0'].includes(result.totalPages) &&
    messages.every(
      (m) =>
        typeof m === 'string' && /^no (results|records|documents)(?: found)?[.]?$/i.test(m.trim()),
    )
  )
    return { rows: [], portalTotal: 0, truncated: false }
  const pages = Number(result.totalPages)
  if (
    !['number', 'string'].includes(typeof result.totalPages) ||
    String(pages) !== String(result.totalPages) ||
    !Number.isSafeInteger(pages) ||
    pages < 0 ||
    pages > 1000 ||
    (pages > 0 && Number(result.currentPage ?? 1) !== 1) ||
    Object.keys(result.validationMessages ?? {}).length
  )
    throw Error('Invalid Wake search')
  const rows = []
  const seen = new Set()
  let capped = false
  let portalTotal = 0
  for (let n = 1; n <= pages; n++) {
    const resultsUrl = base + 'Results/' + search + '?page=' + n
    const response = await request(resultsUrl, (url) =>
      page ? page.fetch(url) : tools.http.request({ url, headers }),
    )
    const pageDom = tools.cheerio.load(response.body.toString())
    const total = /Showing page (\d+) of (\d+) for ([\d,]+) Total Results/i.exec(
      pageDom.root().text().replace(/\s+/g, ' '),
    )
    if (!total || Number(total[1]) !== n || Number(total[2]) !== pages)
      throw Error('Invalid Wake result count')
    const count = Number(total[3].replaceAll(',', ''))
    if (!Number.isSafeInteger(count) || count < 1 || (n > 1 && count !== portalTotal))
      throw Error('Inconsistent Wake results')
    portalTotal = count
    if (
      /(?:more than|first|limited to|maximum of|exceeds?)\s+[\d,]+\s+(?:results|records|documents)/i.test(
        pageDom.root().text(),
      )
    )
      capped = true
    for (const el of pageDom('li.ss-search-row')) {
      const item = pageDom(el)
      const docId = item.attr('data-documentid')
      if (item.find('h1').length !== 1) throw Error('Ambiguous Wake heading')
      const heading = item.find('h1').text()
      const fields = heading.split(/[•\u0095]/).map((s) => s.trim())
      const bp = /\bB:\s*(\d+)\s+P:\s*(\d+)\b/i.exec(heading)
      const dates = [...heading.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g)]
      const date = dates.length === 1 ? dates[0] : null
      const numbers = fields.filter((s) => /^(?:\d{4,}|\d+-\d+)$/.test(s))
      if (numbers.length > 1) throw Error('Ambiguous Wake instrument')
      const instrumentNumber = numbers[0] ?? (bp ? bp[1] + '-' + bp[2] : null)
      /** @param {RegExp} label */
      function column(label) {
        return item
          .find('ul.selfServiceSearchResultColumn')
          .filter((_, ul) => label.test(pageDom(ul).children('li').first().text()))
          .children('li')
          .slice(1)
          .toArray()
          .map((li) => pageDom(li).text().trim())
          .filter(Boolean)
      }
      const labels = column(/document\s*type/i)
      const docType = labels.length === 1 ? labels[0].toUpperCase() : undefined
      const docTypeCode = codes.find((code) => types.get(code) === docType)
      if (!docId || !documentId.test(docId) || !date || !instrumentNumber || !docTypeCode)
        throw Error('Invalid Wake result')
      if (seen.has('doc:' + docId) || seen.has(instrumentNumber))
        throw Error('Duplicate Wake result')
      seen.add('doc:' + docId)
      seen.add(instrumentNumber)
      const recordDate = date[3] + '-' + date[1].padStart(2, '0') + '-' + date[2].padStart(2, '0')
      if (!validDate(recordDate) || recordDate < window.from || recordDate > window.to)
        throw Error('Stale Wake result')
      rows.push({
        schemaVersion: 'elephant.mortgage-index.v1',
        state: 'NC',
        county: 'wake',
        recordDate,
        instrumentNumber,
        requestIdentifier: 'wake-or:' + instrumentNumber,
        request_identifier: 'wake-or:' + instrumentNumber,
        book: bp?.[1] ?? null,
        page: bp?.[2] ?? null,
        docType,
        docTypeCode,
        grantors: column(/grantor|party\s*1/i),
        grantees: column(/grantee|party\s*2/i),
        legalDescriptions: column(/legal/i),
        source: {
          vendor: 'tyler-selfservice',
          key: 'doc:' + docId,
          docId,
          capturedAt: new Date().toISOString(),
        },
      })
    }
  }
  return { rows, portalTotal, truncated: capped || portalTotal !== rows.length }
}
