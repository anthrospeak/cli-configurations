import { createHash } from 'crypto'

// An elephant-cli `prepare` workflow (CLI 2.5.0+): `list` searches a date range, `fetch`
// downloads one listed record's PDF as the capture "document". Each CLI call is its own
// session, so both accept the disclaimer first.
const root = 'https://or.duvalclerk.com'
const gridUrl = root + '/Search/GridResults'
const gridBody = 'page=1&pageSize=5000&sort=&group=&filter='
/** @type {Record<string,number>} */
const typeIds = { MTG: 110, MTGTF: 114, MTGCU: 111, EMTG: 93, MTGG: 112, MTGND: 155, MTGNI: 113 }
const approvalRequired = 'Duval requires operator approval (params.disclaimerApproved === true)'

/** @param {Context} input */
async function open({ params, tools }) {
  if (params?.disclaimerApproved !== true) throw new Error(approvalRequired)
  if (tools.session.duvalAccepted) return
  const path = '/search/Disclaimer?st=/search/SearchTypeDocType'
  const notice = await tools.http.get(root + path)
  if (notice.status !== 200 || notice.url !== root + path)
    throw new Error('Unexpected Duval disclaimer response')
  const digest = createHash('sha256').update(notice.body).digest('hex')
  if (digest !== '7a4874d4896d71d830e6aeac9c3442743dd2d5a1739baf1ea96cdce2250f6a48')
    throw new Error('Duval disclaimer changed. Review before accepting')
  await post(tools, path, 'disclaimer=true')
  tools.session.duvalAccepted = true
}

/** @param {Tools} tools @param {string} path @param {string} body */
async function post(tools, path, body) {
  const response = await request(tools, root + path, {
    method: 'POST',
    body,
    headers: {
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'x-requested-with': 'XMLHttpRequest',
    },
  })
  return response.toString()
}

/** @param {Tools} tools @param {string} url @param {Omit<RequestSpec,'url'>} [options] */
async function request(tools, url, options) {
  return (await reply(tools, url, options)).body
}

/** @param {Tools} tools @param {string} url @param {Omit<RequestSpec,'url'>} [options] @returns {Promise<CliReply>} */
async function reply(tools, url, options) {
  const response = await tools.http.request({ url, ...options })
  const location = response.headers.location ?? response.headers.Location ?? ''
  const prefix = response.body.subarray(0, 65536).toString()
  if (/disclaimer/i.test(location) || /<form\b[^>]*action=["'][^"']*\/Disclaimer\b/i.test(prefix)) {
    tools.session.duvalAccepted = false
    throw new Error('Acclaim disclaimer session expired')
  }
  if (/g-recaptcha|h-captcha|cf-turnstile|verify you are human/i.test(prefix)) {
    throw new Error('Acclaim requires operator intervention')
  }
  const { status } = response
  if (status !== 200 && !(status === 302 && !url.includes('/DocumentPdfAllPages/'))) {
    throw Object.assign(new Error(`Acclaim HTTP ${status}`), { status })
  }
  return response
}

/** @param {string} iso */
function usDate(iso) {
  const [year, month, day] = iso.split('-')
  return [month, day, year].join('/')
}

/** @param {string} instrument */
function detailUrl(instrument) {
  return root + '/Details/GetDocumentByInstrumentNumber/OR/' + instrument
}

function isDate(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}

// A listed row only selects a day and instrument. Fetch repeats the search in its own session.
function indexRow(item) {
  const instrumentNumber = String(item.InstrumentNumber ?? '').trim()
  const recordDate = String(item.RecordDate ?? '')
    .slice(0, 10)
    .replaceAll('/', '-')
  if (!/^\d+$/.test(instrumentNumber) || /^0+$/.test(instrumentNumber) || !isDate(recordDate))
    throw new Error('Invalid Duval instrument or recording day')
  return { instrumentNumber, recordDate, request_identifier: 'duval-or:' + instrumentNumber }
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

/** A fresh node-style session over the CLI's tools. @param {CliTools} tools @returns {Tools} */
function session(tools) {
  return /** @type {Tools} */ (/** @type {unknown} */ ({ ...tools, session: {} }))
}

/** @param {CliListInput} input */
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).some(k => k !== 'disclaimerApproved')) throw Error('Only the operator consent flag is accepted')
  const { rows, portalTotal, truncated } = await search({
    params,
    tools: session(tools),
    window: { from, to },
  })
  return { rows, portalTotal, truncated }
}

/** @param {ListInput} input */
async function search({ params, tools, window, docTypes }) {
  const codes = docTypes?.length ? docTypes : Object.keys(typeIds)
  const ids = codes.map((code) => {
    if (!Object.hasOwn(typeIds, code)) throw new Error('Unknown Duval document type')
    return typeIds[code]
  })
  await open({ params, tools })
  const form = formBody({
    DocTypes: ids.join(','),
    DocTypesDisplay_input: '',
    DocTypesDisplay: '',
    DateRangeList: ' ',
    RecordDateFrom: usDate(window.from),
    RecordDateTo: usDate(window.to),
    'X-Requested-With': 'XMLHttpRequest',
  })
  const html = await post(tools, '/search/SearchTypeDocType?Length=6', form)
  const incomplete = { rows: [], portalTotal: null, truncated: true }
  if (/exceeded the maximum limit/i.test(html)) return incomplete
  const response = await reply(tools, gridUrl, {
    method: 'POST',
    body: gridBody,
    headers: {
      'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'x-requested-with': 'XMLHttpRequest',
    },
  })
  const grid = JSON.parse(response.body.toString())
  if (!Array.isArray(grid.Data)) throw new Error('Invalid Acclaim grid')
  const portalTotal = grid.Total == null ? null : Number(grid.Total)
  if (portalTotal !== null && !Number.isSafeInteger(portalTotal))
    throw new Error('Invalid Acclaim total')
  const rows = grid.Data.map(indexRow)
  // An over-limit request may leave the previous search in the session.
  if (rows.some((row) => row.recordDate < window.from || row.recordDate > window.to))
    return incomplete
  if (portalTotal !== null && rows.length !== portalTotal)
    return { ...incomplete, portalTotal, rows }
  return { rows, portalTotal, truncated: false }
}

export async function fetch({ input: row, params, tools: cli }) {
  if (Object.keys(params ?? {}).some(k => k !== 'disclaimerApproved')) throw Error('Only the operator consent flag is accepted')
  const { instrumentNumber, recordDate, request_identifier } = row ?? {}
  if (
    typeof instrumentNumber !== 'string' ||
    !/^\d+$/.test(instrumentNumber) ||
    /^0+$/.test(instrumentNumber) ||
    !isDate(recordDate) ||
    request_identifier !== 'duval-or:' + instrumentNumber ||
    Object.keys(row).some(
      (key) => !['instrumentNumber', 'recordDate', 'request_identifier'].includes(key),
    )
  )
    throw new Error('Expected an unmodified Duval listing')
  const tools = session(cli)
  const grid = await search({
    params,
    tools,
    window: { from: recordDate, to: recordDate },
  })
  if (
    grid.truncated ||
    grid.rows.filter((r) => r.instrumentNumber === instrumentNumber).length !== 1
  )
    throw new Error('Missing, ambiguous or incomplete Acclaim search result')

  let result
  try {
    result = await download(tools, instrumentNumber)
  } catch (error) {
    if (error?.status === 404 || error?.status === 410)
      throw new Error('missing: Acclaim document HTTP ' + error.status)
    throw error
  }
  const { detail, pdf } = result
  if (pdf.body.subarray(0, 5).toString() !== '%PDF-') throw new Error('Expected an Acclaim PDF')
  // Preserve the exact replies and CLI request metadata. No reconstructed list-row captures.
  await cli.capture.save('index-record', detail)
  await cli.capture.save('document', pdf)
}

async function download(tools, instrument) {
  await request(tools, detailUrl(instrument))
  const detail = await reply(tools, root + '/details/JumpToInstrumentNumber/2/' + instrument)
  const html = detail.body.toString()
  if (
    detail.status !== 200 ||
    /__RequestVerificationToken|ASP\.NET_SessionId|type=["']password/i.test(html)
  )
    throw new Error('Cannot embed Acclaim detail safely')
  const $ = tools.cheerio.load(html)
  const token = $('#hdnTransactionItemId').val()
  if (
    typeof token !== 'string' ||
    !token ||
    $('#hdnInstrumentNumber').val() !== instrument ||
    $('#hdnInstrumentNumber').length !== 1 ||
    $('#hdnTransactionItemId').length !== 1
  )
    throw new Error('Stale or missing Acclaim detail')
  const id = encodeURIComponent(token)
  await request(tools, root + '/Image/StartImageRetrieval/' + id + '/0')
  const pdf = await reply(tools, root + '/Image/DocumentPdfAllPages/' + id)
  return { detail, pdf }
}
