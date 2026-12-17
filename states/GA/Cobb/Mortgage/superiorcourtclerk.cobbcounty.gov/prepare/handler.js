// An elephant-cli `prepare` workflow (CLI 2.5.0+): `list` searches a date range, `fetch`
// saves one listed security deed's page images, joined into one PDF, as the capture "document".
// Each CLI call is its own session, so both accept the disclaimer first, and `fetch` repeats
// the day's search to find the record's row in the viewer.
const root = 'https://superiorcourtclerk.cobbcounty.gov/LandmarkWeb'
const resultsPath = '/Search/GetSearchResults'
const resultsUrl = root + resultsPath
const searchPath = '/search/index?theme=.blue&section=searchCriteriaDocuments&quickSearchSelection='
/** @type {WeakMap<object,{date:string, rows:Map<string,{instrument:string,num:string}>}>} */
const current = new WeakMap()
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
    current.delete(tools.session)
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
  if (tools.session.cobbAccepted) return
  const $ = tools.cheerio.load(await request(tools, '/'))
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

/** @typedef {{state:string, county:string, recordDate:string, instrumentNumber:string, requestIdentifier:string, docType:string, pageCount?:unknown, source:{vendor:string,docId?:string,rowNum?:string}}} Row */
/**
 * Joins the page images into one PDF, saved as the capture "document". Throws on any failure:
 * "missing: ..." for a row that is not a Cobb security deed, anything else is worth retrying.
 * @param {CliFetchInput<Row>} input
 */
export async function fetch({ params, tools: cli, input: row }) {
  if (!cli.capture) throw Error('fetch needs the CLI capture tools')
  const tools = session(cli)
  const docId = row.source?.docId
  if (params?.disclaimerApproved !== true) throw Error(approval)
  if (
    row.state !== 'GA' ||
    row.county !== 'cobb' ||
    row.docType !== 'SECURITY DEED' ||
    row.requestIdentifier !== 'cobb-or:' + row.instrumentNumber ||
    row.source?.vendor !== 'landmark' ||
    !/^\d{4}-\d\d-\d\d$/.test(row.recordDate) ||
    !docId ||
    !/^\d+$/.test(docId)
  )
    throw Error('missing: Invalid Cobb security deed')
  /** @type {CliReply[]} */
  const pages = []
  try {
    await open({ params, tools })
    const date = row.recordDate
    if (current.get(tools.session)?.date !== date) {
      await search({ params, tools, window: { from: date, to: date } })
    }
    const match = current.get(tools.session)?.rows.get(docId)
    if (!match || match.instrument !== row.instrumentNumber)
      throw Error('Cobb search did not match')
    const viewer = (
      await request(tools, '/Document/Index', {
        id: docId,
        row: match.num,
        time: new Date().toString(),
        navigationType: '',
      })
    ).toString()
    const count = Number(/var\s+imageCount\s*=\s*(\d+)\s*;/.exec(viewer)?.[1])
    if (
      !Number.isSafeInteger(count) ||
      count < 1 ||
      (row.pageCount != null && row.pageCount !== count)
    )
      throw Error('Invalid Cobb image count')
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
      query.getAll('documentid').join() !== docId ||
      query.getAll('pagenum').join() !== '1' ||
      !/[?&]pageNum=1(?:&|$)/.test(path)
    )
      throw Error('Stale Cobb image link')
    for (let p = 1; p <= count; p++) {
      const page = await reply(tools, path.replace(/([?&]pageNum=)1(?=&|$)/, '$1' + p))
      // A whole PNG: its signature and its final IEND chunk.
      if (
        page.body.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
        page.body.subarray(-12).toString('hex') !== '0000000049454e44ae426082'
      )
        throw Error('Incomplete Cobb page')
      pages.push(page)
    }
  } catch (error) {
    throw Error('Cobb document request failed', { cause: error })
  }
  // Only a complete page set is saved: nothing is written until every page has arrived.
  const sourceUrl = root + '/Document/Index'
  await savePdf(cli.capture, pdfFromPngs(pages.map((page) => page.body)), sourceUrl)
  await saveRecord(cli.capture, row)
}

/** @param {string} iso */
function usDate(iso) {
  const [year, month, day] = iso.split('-')
  return [month, day, year].join('/')
}

/** @param {Tools} tools @param {Record<string,string>} raw @param {string} capturedAt @param {object} request */
function indexRow(tools, raw, capturedAt, request) {
  const id = /^doc_(\d+)(?:_(\d+))?$/.exec(raw.DT_RowId)
  if (!id || !/^hidden_\d+/.test(raw[24])) throw Error('Unknown Cobb result layout')
  const [, docId, rowNum] = id
  /** @param {number} i */
  function values(i) {
    return String(raw[i] ?? '')
      .replace(/^(nobreak_|hidden_|legalfield_|unclickable_)/i, '')
      .split(/<div class=['"]nameSeperator['"]><\/div>/i)
      .map((s) => tools.cheerio.load(s, null, false).text().trim())
      .filter((s) => s && s !== '...')
  }
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(values(7)[0])
  if (!date || values(8)[0] !== 'SECURITY DEED') throw Error('Unexpected Cobb record')
  const recordDate = [date[3], date[1].padStart(2, '0'), date[2].padStart(2, '0')].join('-')
  const book = values(10)[0] || null,
    page = values(11)[0] || null
  const instrumentNumber = values(12)[0] || (book && page ? book + '-' + page : docId)
  return {
    schemaVersion: 'elephant.mortgage-index.v1',
    county: 'cobb',
    state: 'GA',
    requestIdentifier: 'cobb-or:' + instrumentNumber,
    instrumentNumber,
    recordDate,
    docType: 'SECURITY DEED',
    book,
    page,
    bookType: values(9)[0] || null,
    pageCount: null,
    parcelNumber: null,
    grantors: values(5),
    grantees: values(6),
    legalDescriptions: values(15),
    source: {
      vendor: 'landmark',
      key: 'doc:' + docId,
      docId,
      rowNum,
      capturedAt,
      record: { type: 'application/json', text: JSON.stringify(raw), url: resultsUrl, request },
    },
  }
}

/** @param {CliListInput} input */
export async function list({ from, to, params, tools }) {
  return search({ params, tools: session(tools), window: { from, to }, docTypes: params?.docTypes })
}

/** @param {ListInput} input */
async function search({ params, tools, window, docTypes }) {
  if (docTypes?.length && docTypes.join() !== 'SECURITY DEED')
    throw Error('Cobb only supports SECURITY DEED')
  await open({ params, tools })
  if (!tools.session.cobbForm) throw Error('Cobb search form unavailable')
  current.delete(tools.session)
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
  const capturedAt = new Date().toISOString()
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
    const reply = await request(tools, resultsPath, query)
    const source = {
      method: 'POST',
      url: resultsUrl,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: formBody(query),
    }
    const grid = JSON.parse(reply.toString())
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
    rows.push(...data.map((raw) => indexRow(tools, raw, capturedAt, source)))
    if (data.length !== length || rows.length >= Math.min(cap, portalTotal)) break
  }
  if (
    rows.some((r) => r.recordDate < window.from || r.recordDate > window.to) ||
    new Set(rows.map((r) => r.source.docId)).size !== rows.length ||
    new Set(rows.map((r) => r.requestIdentifier)).size !== rows.length
  )
    throw Error('Stale or duplicate Cobb records')
  const truncated = rows.length !== portalTotal || portalTotal >= cap
  if (!truncated && window.from === window.to) {
    current.set(tools.session, {
      date: window.from,
      rows: new Map(
        rows.map((r) => [
          r.source.docId,
          { instrument: r.instrumentNumber, num: r.source.rowNum ?? '1' },
        ]),
      ),
    })
  }
  return { rows, portalTotal, truncated }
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
