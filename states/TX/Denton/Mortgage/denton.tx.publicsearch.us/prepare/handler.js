// An elephant-cli `prepare` workflow (CLI 2.6.0+): `list` searches one recording day through
// PublicSearch's own UI and reads the WebSocket reply, `fetch` saves one listed document's public
// page images, joined into one PDF, as the capture "document". Both need a Chrome tab attached
// with --cdp-url: the CLI observes WebSocket frames over CDP only (BiDi/Firefox rejects them).
// Nothing persists between CLI calls, so every call starts again from the Quick Search page.
/** @typedef {import('./stage.js').Row & {pageCount?:number|null}} IndexedRow */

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

// County-specific codes measured in the team's transaction harvest (§5).
const profiles = new Map([
  ['bexar', { mortgages: ['DT', 'MORTG', 'M MORTG'], deeds: ['DEED'] }],
  ['collin', { mortgages: ['DT'], deeds: ['DEED'] }],
  [
    'dallas',
    {
      mortgages: ['DT', 'CORR DT', 'D/T & ASGMT', 'MTG', 'MDT', 'MORTGAGE'],
      deeds: ['WD', 'DE', 'QCD', 'GD', 'SD'],
    },
  ],
  [
    'denton',
    {
      mortgages: ['DT', 'MTG', 'MDT', 'ASSUMED MORTGAG', 'COLLATERAL MTG', 'AMENDED MORTGAG'],
      deeds: ['WD', 'DE', 'QCD', 'GD', 'CORRTN WAR DEED'],
    },
  ],
  ['tarrant', { mortgages: ['DT', 'MDT'], deeds: ['D', 'MD'] }],
])

/** @param {BrowserFrame} frame */
function message(frame) {
  try {
    return JSON.parse(frame.payload)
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

/** @param {string} county @param {string} date @param {TexasRecord} doc @param {string} url */
function normalize(county, date, doc, url) {
  const docId = doc.docId ?? doc.id
  const instrumentNumber = String(doc.documentNumber ?? doc.instrumentNumber ?? '').trim()
  const recorded = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(doc.recordedDate)
  if (
    !recorded ||
    date !==
      recorded[3] + '-' + recorded[1].padStart(2, '0') + '-' + recorded[2].padStart(2, '0') ||
    !docId ||
    !/^\d+$/.test(String(docId)) ||
    !/^[A-Z\d-]+$/.test(instrumentNumber) ||
    (county === 'denton' && !/^\d{4}-\d+$/.test(instrumentNumber))
  )
    throw Error('Unexpected PublicSearch result')
  /** @param {string} type */
  const names = (type) =>
    (doc.parties ?? []).flatMap((p) => (p.type === type && p.name ? [p.name] : []))
  return {
    schemaVersion: 'elephant.mortgage-index.v1',
    county,
    state: 'TX',
    requestIdentifier: county + '-or:' + instrumentNumber,
    instrumentNumber,
    recordDate: date,
    recordTime: doc.recordedTime ?? null,
    docTypeCode: doc.docTypeCode,
    docType: doc.docType ?? null,
    pageCount: doc.pageCount ?? null,
    grantors: names('grantor'),
    grantees: names('grantee'),
    legalDescriptions: (doc.legals ?? []).flatMap((l) => (l.description ? [l.description] : [])),
    source: {
      vendor: 'publicsearch',
      docId,
      imageId: doc.imageId ?? null,
      detailUrl: 'https://' + county + '.tx.publicsearch.us/doc/' + docId,
      // The record from the WebSocket reply behind the results page at this URL.
      record: { type: 'application/json', text: JSON.stringify(doc), url },
    },
  }
}

/**
 * @typedef {ReturnType<typeof normalize> & {transaction?: {method:string, documents:{instrument:string,docTypeCode:string,offset:number}[]}}} RecordRow
 */

/** @param {string} name */
function party(name) {
  const normalized = name
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
  return normalized.length < 4 ||
    !normalized.includes(' ') ||
    /\b(BANK|MORTGAGE|MERS|LENDER|TRUSTEE|COUNTY|REDACTED|UNKNOWN)\b/.test(normalized)
    ? ''
    : normalized
}

/** @param {RecordRow[]} rows @param {string[]} codes @param {boolean} complete */
function closings(rows, codes, complete) {
  const loans = rows.filter((r) => !codes.includes(r.docTypeCode))
  /** @type {string[]} */
  const gaps = []
  if (!complete) return { rows: loans, gaps }
  // Match only within the same day's recording sequence. No deed on proximity alone.
  const deeds = new Map(
    rows.filter((r) => codes.includes(r.docTypeCode)).map((r) => [r.instrumentNumber, r]),
  )
  const linked = new Set()
  for (const loan of loans) {
    const parts = /^(.*?)(\d+)$/.exec(loan.instrumentNumber)
    if (!parts) continue
    const borrowers = new Set(loan.grantors.map(party).filter(Boolean))
    if (!borrowers.size) continue
    const matches = []
    for (let offset = -5; offset <= 5; offset++) {
      const seq = BigInt(parts[2]) + BigInt(offset)
      if (seq < 0n) continue
      const instrument = parts[1] + String(seq).padStart(parts[2].length, '0')
      const deed = deeds.get(instrument)
      if (deed?.grantees.some((name) => borrowers.has(party(name))))
        matches.push({ instrument, docTypeCode: deed.docTypeCode, offset })
    }
    if (matches.length > 1 && !gaps.length) gaps.push('ambiguous closing deeds')
    if (matches.length !== 1) continue
    loan.transaction = { method: 'adjacent+buyer=borrower', documents: matches }
    linked.add(matches[0].instrument)
  }
  for (const [instrument, deed] of deeds) if (linked.has(instrument)) loans.push(deed)
  return { rows: loans, gaps }
}

/**
 * Lists one recording day's configured mortgage (and closing deed) documents.
 * @param {CliListInput & {tools: {page?: CliPage}}} input
 */
export async function list({ from, to, params, tools }) {
  const docTypes = params?.docTypes
  const county = params?.county
  const profile = county && profiles.get(county)
  if (!county || !profile) throw Error('Missing or unsupported PublicSearch county')
  const { mortgages, deeds } = profile
  if (
    from !== to ||
    !/^\d{4}-\d\d-\d\d$/.test(from) ||
    !Number.isFinite(Date.parse(from)) ||
    new Date(from).toISOString().slice(0, 10) !== from ||
    !docTypes?.length ||
    new Set(docTypes).size !== docTypes.length ||
    !docTypes.some((code) => mortgages.includes(code)) ||
    docTypes.some((code) => !mortgages.includes(code) && !deeds.includes(code))
  )
    throw Error('Expected one recording day and configured document types')
  const host = county + '.tx.publicsearch.us'
  const day = from.replaceAll('-', '')
  const recordedDateRange = day + ',' + day
  const requestedTypes = [...docTypes].sort().join(',')
  const page = browser(tools)
  /** @type {RecordRow[]} */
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
    if (event.type.startsWith('@kofile/FETCH_DOCUMENTS_REJECTED/')) {
      if (restricted.test(JSON.stringify(event.payload)))
        hold('search rejected by an access prompt')
      throw Error('Search rejected')
    }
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
      const doc = data.byHash?.[id]
      if (!doc || !docTypes.includes(doc.docTypeCode))
        throw Error('Unexpected PublicSearch document type')
      const row = normalize(county, from, doc, 'https://' + host + route)
      const docId = String(row.source.docId)
      if (instruments.has(row.instrumentNumber) || seen.has(docId)) break pages
      instruments.add(row.instrumentNumber)
      seen.add(docId)
      rows.push(row)
    }
  } while (rows.length < total && total <= 10_000)
  const truncated = rows.length !== total
  return {
    ...closings(rows, deeds, !truncated),
    listedCount: rows.length,
    portalTotal: total,
    truncated,
  }
}

/** @param {BrowserFrame} frame */
function viewer(frame) {
  if (frame.direction !== 'received') return
  const event = message(frame)
  if (event?.type === 'document') return event.payload
}

/**
 * Joins one listed document's public page images into one PDF, the capture "document". Throws on
 * any failure: "missing: ..." for an invalid row or a record with no public images, a message
 * containing "operator" for an access prompt or secured record, anything else is worth retrying.
 * @param {CliFetchInput<IndexedRow> & {tools: {page?: CliPage}}} input
 */
export async function fetch({ input: row, tools }) {
  if (!tools.capture) throw Error('fetch needs the CLI capture tools')
  const { docId, detailUrl } = row.source ?? {}
  const origin = 'https://' + row.county + '.tx.publicsearch.us'
  if (
    row.state !== 'TX' ||
    !profiles.has(row.county) ||
    row.requestIdentifier !== row.county + '-or:' + row.instrumentNumber ||
    row.source.vendor !== 'publicsearch' ||
    !/^\d+$/.test(String(docId)) ||
    detailUrl !== origin + '/doc/' + docId
  )
    throw Error('missing: Unexpected PublicSearch index row')
  const page = browser(tools)
  const since = await openRoute(page, origin, '/doc/' + docId)
  const frame = await publicFrame(page, since, (f) => Boolean(viewer(f)))
  const doc = viewer(frame)
  if (doc.isSecured === true) hold('secured viewer document')
  if (
    doc.isSecured !== false ||
    String(doc.id) !== String(docId) ||
    String(doc.docNumber) !== row.instrumentNumber ||
    !Array.isArray(doc.urls) ||
    (row.pageCount != null && row.pageCount !== doc.pageCount)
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
  // Download and check every page before saving any, so a failed call leaves no partial document.
  /** @type {CliReply[]} */
  const images = []
  for (const path of doc.urls) {
    const image = await page.fetch(origin + path)
    if (image.status !== 200 || image.body.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a')
      throw Error('Page unavailable')
    images.push(image)
  }
  await savePdf(tools.capture, pdfFromPngs(images.map((image) => image.body)), detailUrl)
  await saveRecord(tools.capture, row)
}

/**
 * Joins PNG page images, in order, into one PDF with one image per page, so the mortgage
 * transform gets a single document. Opaque, non-interlaced PNGs go in without re-encoding: PDF
 * reads their compressed scanlines as they are. Others would need decompressing, which the CLI's
 * engine cannot do, so they fail. The same pages always give the same bytes.
 * @param {Uint8Array[]} pages
 */
export function pdfFromPngs(pages) {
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
    for (let at = 8; at + 12 <= png.length && !chunks.IEND;) {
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
  objects[1] = [`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`]
  /** @type {Uint8Array[]} */
  const parts = []
  let length = 0
  /** @param {string | Uint8Array} part */
  const add = (part) => {
    const bytes = typeof part === 'string' ? Buffer.from(part) : part
    parts.push(bytes)
    length += bytes.length
  }
  add('%PDF-1.4\n')
  const offsets = objects.map((body, i) => {
    const offset = length
    for (const part of [`${i + 1} 0 obj\n`, ...body, '\nendobj\n']) add(part)
    return `${String(offset).padStart(10, '0')} 00000 n \n`
  })
  add(
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`,
  )
  return Buffer.concat(parts)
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

/**
 * Saves the clerk's own search record, as listed, as the capture "index-record". The county's
 * mortgage transform reads it for what the PDF cannot give reliably: the instrument number and
 * the recording date.
 * @param {NonNullable<CliTools['capture']>} capture @param {Record<string, any>} row
 */
async function saveRecord(capture, row) {
  const record = /** @type {ClerkRecord | undefined} */ (row.source?.record)
  if (!record?.text) throw new Error('Row has no clerk record: list its day again')
  const { type, text, url, request } = record
  const body = Buffer.from(text)
  const encoded = base64(body)
  await capture.save('index-record', {
    status: 200,
    headers: {},
    type,
    url,
    request,
    body,
    encoded,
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
