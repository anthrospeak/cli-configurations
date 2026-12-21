// PublicSearch sends the index and viewer responses on WebSockets. Both list and
// fetch require the CLI's Chrome CDP page. Fetch repeats the index lookup so
// none of its captures, including the clerk record, comes from caller JSON.
import { createHash } from 'crypto'

const origin = 'https://denton.tx.publicsearch.us'
const mortgages = ['DT', 'MTG', 'MDT', 'ASSUMED MORTGAG', 'COLLATERAL MTG', 'AMENDED MORTGAG']

const needsBrowser =
  'Texas PublicSearch needs a browser: pass --cdp-url (Chrome; WebSocket frames are CDP-only)'

/** @param {{page?: CliPage}} tools @returns {CliPage} */
function browser(tools) {
  if (!tools.page) throw Error(needsBrowser)
  return tools.page
}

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

// Preserve the spelling of bare integer IDs (including byOrder keys) before
// JSON.parse can round them. Leave quoted text and page counts untouched.
function parsePublicSearch(text) {
  const token = /"(?:pageCount|totalPages)"\s*:\s*\d+|"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?/g
  return JSON.parse(text.replace(token, (s) => /^(?:0|[1-9]\d*)$/.test(s) ? '"' + s + '"' : s))
}

/** @param {BrowserFrame} frame */
function message(frame) {
  try {
    return parsePublicSearch(frame.payload)
  } catch {
    return null // Non-JSON heartbeat.
  }
}

const restricted =
  /access (is )?denied|forbidden|verify (that )?you are human|captcha|(?:sign in|login|payment|purchase|subscription) (?:is )?required|accept (?:the |these )?(?:terms|disclaimer)|agree to (?:the )?terms|pay to (?:view|download)|too many requests/i

// The node paused the site for a person here; the CLI ends the call and the node pauses the site.
/** @param {string} why @returns {never} */
function hold(why) {
  throw Error('Needs operator review: ' + why)
}

/**
 * Opens Quick Search, then routes the single-page app to `route`. Returns the last WebSocket
 * frame sequence seen before routing, so replies to this route are read after it.
 * @param {CliPage} page
 * @param {string} origin
 * @param {string} route
 */
async function openRoute(page, origin, route) {
  const reply = await page.goto(origin + '/', { waitForWebSocket: 'frame', timeoutMs: 15000 })
  if (reply?.status !== 200) throw Error('Public search unavailable')
  const { lastSeq } = await page.websocketFrames()
  const opened = await page.evaluate(
    `(path) => {
      const text = document.body.innerText
      if (${restricted}.test(text)) return 'hold'
      if (!/quick search/i.test(text)) return false
      history.pushState({}, '', path)
      dispatchEvent(new PopStateEvent('popstate'))
      return true
    }`,
    route,
  )
  if (opened === 'hold') hold('public search unavailable behind an access prompt')
  if (opened !== true) throw Error('Public search unavailable')
  return lastSeq
}

/**
 * @param {CliPage} page
 * @param {number} since
 * @param {(frame: BrowserFrame) => boolean} matches
 */
async function publicFrame(page, since, matches) {
  // A string alone is evaluated as a single expression in the page.
  const inspect = `${restricted}.test(document.body?.innerText || '')`
  const prompt = 'public search unavailable behind an access prompt'
  if (await page.evaluate(inspect)) hold(prompt)
  try {
    return await page.waitForWebSocketFrame(matches, { since })
  } finally {
    // A prompt can replace results entirely, without sending a reply.
    if (await page.evaluate(inspect)) hold(prompt)
  }
}

function validDate(date) {
  return (
    typeof date === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(date) &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date
  )
}

// A list row is only a selector. Keep the search result
// privately during the search for fetch, never round-trip them through input.
function entry(date, doc) {
  const docId = doc.docId ?? doc.id
  const instrumentNumber = doc.documentNumber ?? doc.docNumber ?? doc.instrumentNumber
  const recorded = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(doc.recordedDate)
  if (
    typeof doc.recordedDate !== 'string' || !recorded ||
    date !==
      recorded[3] + '-' + recorded[1].padStart(2, '0') + '-' + recorded[2].padStart(2, '0') ||
    typeof docId !== 'string' || !/^\d+$/.test(docId) || !/[1-9]/.test(docId) ||
    typeof instrumentNumber !== 'string' ||
    !/^\d{4}-\d+$/.test(instrumentNumber) ||
    !instrumentNumber.startsWith(date.slice(0, 4) + '-') ||
    (doc.docNumber != null && doc.docNumber !== instrumentNumber) ||
    (doc.instrumentNumber != null && !sameInstrument(instrumentNumber, doc.instrumentNumber))
  )
    throw Error('Unexpected Denton index identity or recording date')
  return {
    selector: {
      request_identifier: 'denton-or:' + instrumentNumber,
      docId,
      instrumentNumber,
      recordDate: date,
      docTypeCode: doc.docTypeCode,
    },
    doc,
  }
}

export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected workflow parameters')
  if (from !== to || !validDate(from)) throw Error('Expected one recording day')
  const docTypes = mortgages
  const { rows, total } = await search(from, docTypes, tools)
  return {
    rows: rows.map((entry) => entry.selector),
    listedCount: rows.length,
    portalTotal: total,
    truncated: rows.length !== total,
  }
}

async function search(from, docTypes, tools) {
  const county = 'denton'
  const host = county + '.tx.publicsearch.us'
  const day = from.replaceAll('-', '')
  const recordedDateRange = day + ',' + day
  const requestedTypes = [...docTypes].sort().join(',')
  const page = browser(tools)
  const rows = []
  /** @type {number|undefined} */
  let total
  const instruments = new Set()
  const seen = new Set()
  pages: do {
    const offset = String(rows.length)
    const query = formBody({
      department: 'RP',
      docTypes: docTypes.join(','),
      recordedDateRange,
      searchType: 'advancedSearch',
      limit: '250',
      offset,
    })
    const route = '/results?' + query
    const since = await openRoute(page, 'https://' + host, route)
    let correlation = ''
    const frame = await publicFrame(page, since, (item) => {
      if (item.url?.split('?')[0] !== 'wss://' + host + '/ws') return false
      const event = message(item)
      if (typeof event?.type !== 'string') return false
      if (item.direction === 'sent' && event.type.startsWith('@kofile/FETCH_DOCUMENTS/')) {
        const search = event.payload?.query
        if (
          search?.recordedDateRange === recordedDateRange &&
          String(search.offset ?? 0) === offset &&
          (!search.department || search.department === 'RP') &&
          (!search.docTypes ||
            String(search.docTypes).split(',').sort().join(',') === requestedTypes)
        )
          correlation = event.correlationId
      }
      return (
        item.direction === 'received' &&
        Boolean(correlation) &&
        event.correlationId === correlation &&
        /^@kofile\/FETCH_DOCUMENTS_(FULFILLED|REJECTED)\//.test(event.type)
      )
    })
    const event = message(frame)
    if (event.type.startsWith('@kofile/FETCH_DOCUMENTS_REJECTED/')) hold('search rejected')
    const payload = event.payload
    const data = payload?.data
    const rawCount = (payload?.meta ?? data?.meta)?.numRecords
    const portalTotal = Number(rawCount)
    if (
      !/^\d+$/.test(String(rawCount)) ||
      !Number.isSafeInteger(portalTotal) ||
      !Array.isArray(data?.byOrder)
    )
      throw Error('Unexpected PublicSearch count')
    total ??= portalTotal
    if (!data.byOrder.length || total !== portalTotal) break
    if (data.byOrder.length > 250 || rows.length + data.byOrder.length > total)
      throw Error('Unexpected PublicSearch count')
    for (const id of data.byOrder) {
      if (typeof id !== 'string') throw Error('Invalid result identifier')
      const doc = data.byHash?.[id]
      if (!doc || !docTypes.includes(doc.docTypeCode))
        throw Error('Unexpected PublicSearch document type')
      const row = entry(from, doc)
      const { docId, instrumentNumber } = row.selector
      if (instruments.has(instrumentNumber) || seen.has(docId)) break pages
      instruments.add(instrumentNumber)
      seen.add(docId)
      rows.push(row)
    }
  } while (rows.length < total && total <= 10_000)
  return { rows, total }
}

// Denton prefixes docNumber with the recording year. The site's
// instrumentNumber and the clerk's cover sheet can use the exact suffix alone.
function sameInstrument(full, printed) {
  return printed === full || printed === full.slice(5)
}

function viewerDay(value) {
  if (typeof value !== 'string') return null
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)
  const day = parts ? parts[3] + '-' + parts[1].padStart(2, '0') + '-' + parts[2].padStart(2, '0') : value
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day ? day : null
}

function viewer(frame) {
  if (frame.direction !== 'received' || !frame.url?.startsWith('wss://denton.tx.publicsearch.us/'))
    return
  const event = message(frame)
  if (event?.type === 'document') return event.payload
}

export async function fetch({ input: row, params, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected workflow parameters')
  if (!tools.capture) throw Error('fetch needs the CLI capture tools')
  if (
    !row ||
    Object.keys(row).sort().join(',') !==
      'docId,docTypeCode,instrumentNumber,recordDate,request_identifier' ||
    !validDate(row.recordDate) ||
    typeof row.docId !== 'string' ||
    !/^\d+$/.test(row.docId) || !/[1-9]/.test(row.docId) ||
    typeof row.instrumentNumber !== 'string' ||
    !/^\d{4}-\d+$/.test(row.instrumentNumber) ||
    !row.instrumentNumber.startsWith(row.recordDate.slice(0, 4) + '-') ||
    row.request_identifier !== 'denton-or:' + row.instrumentNumber ||
    !mortgages.includes(row.docTypeCode)
  )
    throw Error('missing: Expected an unmodified Denton mortgage selector')
  const { rows, total } = await search(row.recordDate, [row.docTypeCode], tools)
  const match = rows.find(({ selector }) =>
    Object.keys(selector).every((k) => selector[k] === row[k]),
  )
  if (rows.length !== total || !match) throw Error('missing: No unique Denton index match')
  if (match.doc.isSecured === true) hold('secured index document')
  const { docId, instrumentNumber } = match.selector
  const detailUrl = origin + '/doc/' + docId
  const page = browser(tools)
  const since = await openRoute(page, origin, '/doc/' + docId)
  const frame = await publicFrame(page, since, (f) => Boolean(viewer(f)))
  const doc = viewer(frame)
  if (doc.isSecured === true) hold('secured viewer document')
  if (
    doc.isSecured !== false ||
    viewerDay(doc.recordedDate) !== match.selector.recordDate ||
    (doc.docType ?? doc.docTypeCode) !== match.selector.docTypeCode ||
    (doc.docTypeCode != null && doc.docTypeCode !== match.selector.docTypeCode) ||
    (doc.docId != null && doc.docId !== doc.id) ||
    (doc.documentNumber != null && doc.documentNumber !== instrumentNumber) ||
    (doc.instrumentNumber != null && !sameInstrument(instrumentNumber, doc.instrumentNumber)) ||
    doc.id !== docId ||
    doc.docNumber !== instrumentNumber ||
    !Array.isArray(doc.urls) ||
    !Number.isSafeInteger(doc.pageCount) ||
    doc.pageCount < 1 ||
    (match.doc.pageCount != null && Number(match.doc.pageCount) !== doc.pageCount)
  )
    throw Error('Unexpected viewer document')
  if (doc.totalPages === 0 && doc.urls.length === 0 && doc.pageCount > 0)
    throw Error('missing: No public images available')
  if (!doc.urls.length || doc.urls.length !== doc.pageCount || doc.totalPages !== doc.pageCount)
    throw Error('Unexpected viewer document')
  const paths = new Set()
  for (const url of doc.urls) {
    if (
      typeof url !== 'string' ||
      !url.startsWith('/files/documents/' + docId + '/images/') ||
      !/^\/files\/documents\/\d+\/images\/[\w.-]+\.png(?:\?[^#\s]*)?$/.test(url) ||
      paths.has(url.split('?')[0])
    )
      throw Error('Unexpected viewer document image')
    paths.add(url.split('?')[0])
  }
  // Download and check up to four pages before saving any, so a failed call leaves no partial document.
  /** @type {CliReply[]} */
  const images = []
  for (const path of doc.urls.slice(0, 4)) {
    const image = await page.fetch(origin + path)
    if (
      image.url !== origin + path ||
      image.status !== 200 ||
      image.body.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
    )
      throw Error('Page unavailable')
    images.push(image)
  }
  // Preserve the single-document WebSocket message, including its original formatting.
  // Redact only visitor credentials. The search result and caller are not capture sources.
  const record = Buffer.from(
    frame.payload.replace(/("(?:authToken|ip)"\s*:\s*")(?:\\.|[^"\\])*"/g, '$1[redacted]"'),
  )
  const pdf = pdfFromPngs(images.map((image) => image.body), record)
  await savePdf(tools.capture, pdf, detailUrl)
  await tools.capture.save('index-record', {
    status: 200,
    headers: {},
    type: 'application/json',
    url: detailUrl,
    body: record,
    encoded: base64(record),
  })
}

/**
 * Joins PNG page images, in order, into one PDF with one image per page, so the mortgage
 * transform gets a single document. Opaque, non-interlaced PNGs go in without re-encoding: PDF
 * reads their compressed scanlines as they are. Others would need decompressing, which the CLI's
 * engine cannot do, so they fail. The same pages always give the same bytes.
 * @param {Uint8Array[]} pages
 * @param {Buffer} record
 */
export function pdfFromPngs(pages, record) {
  /** @type {(string | Uint8Array)[][]} */
  const objects = [['<< /Type /Catalog /Pages 2 0 R >>'], []]
  /** @type {string[]} */
  const kids = []
  for (const [i, png] of pages.entries()) {
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
    /** @type {Record<string, Uint8Array>} */
    const chunks = {}
    /** @type {Uint8Array[]} */
    const data = []
    for (let at = 8; at + 12 <= png.length && !chunks.IEND; ) {
      const end = at + 8 + view.getUint32(at)
      if (end + 4 > png.length) break
      const tag = String.fromCharCode(...png.subarray(at + 4, at + 8))
      if (tag === 'IDAT') data.push(png.subarray(at + 8, end))
      else chunks[tag] = png.subarray(at + 8, end)
      at = end + 4
    }
    const { IHDR, PLTE, tRNS, IEND, pHYs } = chunks
    if (!IHDR || !data.length || !IEND) throw Error(`Page ${i + 1} is not a complete PNG`)
    const header = new DataView(IHDR.buffer, IHDR.byteOffset, IHDR.byteLength)
    const [width, height] = [header.getUint32(0), header.getUint32(4)]
    const [bits, type, , , interlaced] = IHDR.subarray(8)
    const space =
      type === 0
        ? '/DeviceGray'
        : type === 2
          ? '/DeviceRGB'
          : type === 3 && PLTE
            ? `[/Indexed /DeviceRGB ${PLTE.length / 3 - 1} <${Buffer.from(PLTE).toString('hex')}>]`
            : null
    if (!space || tRNS || interlaced || !width || !height)
      throw Error(`Page ${i + 1} is a PNG type that cannot go into a PDF (type ${type})`)
    // The scan's own resolution when it states one, or else US Letter width.
    const size =
      pHYs?.length === 9 && pHYs[8] === 1 ? new DataView(pHYs.buffer, pHYs.byteOffset) : null
    const dpi = size && size.getUint32(0) === size.getUint32(4) ? size.getUint32(0) * 0.0254 : 0
    const scale = dpi >= 50 && dpi <= 1200 ? 72 / dpi : 612 / width
    const [w, h] = [width, height].map((n) => Math.round(n * scale * 100) / 100)
    const draw = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`
    const length = data.reduce((sum, d) => sum + d.length, 0)
    const id = objects.length + 1
    objects.push(
      [
        `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace ${space} /BitsPerComponent ${bits} /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors ${type === 2 ? 3 : 1} /BitsPerComponent ${bits} /Columns ${width} >> /Length ${length} >>\nstream\n`,
        ...data,
        '\nendstream',
      ],
      [`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`],
      [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${id} 0 R >> >> /Contents ${id + 1} 0 R >>`,
      ],
    )
    kids.push(`${id + 2} 0 R`)
  }
  if (!kids.length) throw Error('No pages to join')
  objects[1] = [`<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(' ')}] >>`]
  /** @type {Uint8Array[]} */
  const parts = []
  let length = 0
  /** @param {string | Uint8Array} part */
  const add = (part) => {
    const bytes = typeof part === 'string' ? Buffer.from(part) : part
    parts.push(bytes)
    length += bytes.length
  }
  // Reserve fixed space so the digest will not change the PDF offsets.
  const prefix = '%PDF-1.4\n%PublicSearch-sha256 '
  const offset = prefix.length + 64 + 1
  add(prefix + '0'.repeat(64) + '\n')
  const offsets = objects.map((body, i) => {
    const offset = length
    for (const part of [`${i + 1} 0 obj\n`, ...body, '\nendobj\n']) add(part)
    return `${String(offset).padStart(10, '0')} 00000 n \n`
  })
  add(
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`,
  )
  // Bind the two captures without altering the image data or the PDF offsets.
  const rest = Buffer.concat(parts).subarray(offset)
  const digest = createHash('sha256').update(record).update(rest).digest('hex')
  return Buffer.concat([Buffer.from(prefix + digest + '\n'), rest])
}

/**
 * Saves the joined PDF as the capture "document". @param {NonNullable<CliTools['capture']>} capture
 * @param {Buffer} body @param {string} sourceUrl
 */
async function savePdf(capture, body, sourceUrl) {
  await capture.save('document', {
    status: 200,
    headers: {},
    type: 'application/pdf',
    url: sourceUrl,
    body,
    encoded: base64(body),
  })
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
