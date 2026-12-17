// An elephant-cli `prepare` workflow (CLI 2.5.0+): `list` searches a date range, `fetch`
// downloads one listed record's watermarked PDF as the capture "document".
const root = 'https://publicaccess.hillsclerk.com/Public/ORIUtilities/'
const searchUrl = root + 'DocumentSearch/api/Search'
/** @type {Record<string,string>} */
const labels = {
  MTG: 'MORTGAGE',
  MTGNDOC: 'MORTGAGE NO DOC STAMPS',
  MTGNT: 'MORTGAGE EXEMPT TAXES',
  MTGNIT: 'MORTGAGE NO INTANGIBLE TAXES',
  MTGREV: 'MORTGAGE REVERSE',
}
const HOUR = 3600000
/** Midnight UTC of the nth Sunday of a month. @param {number} year @param {number} month @param {number} nth */
function sunday(year, month, nth) {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay()
  return Date.UTC(year, month, 1 + ((7 - first) % 7) + 7 * (nth - 1))
}

/**
 * The America/New_York calendar date of an instant, as YYYY-MM-DD. The CLI's engine has no
 * Intl, so this follows the US rules since 2007: daylight time from 2:00 EST on the second
 * Sunday of March to 2:00 EDT on the first Sunday of November.
 * @param {number} ms
 */
export function easternDate(ms) {
  const year = new Date(ms).getUTCFullYear()
  if (!Number.isFinite(ms) || year < 2007)
    throw new RangeError('Unsupported date for America/New_York')
  const start = sunday(year, 2, 2) + 7 * HOUR
  const end = sunday(year, 10, 1) + 6 * HOUR
  return new Date(ms + (ms >= start && ms < end ? -4 : -5) * HOUR).toISOString().slice(0, 10)
}

/** @param {string} iso */
function usDate(iso) {
  const [year, month, day] = iso.split('-')
  return [month, day, year].join('/')
}

function validateRecord(item) {
  if (!Number.isSafeInteger(item.Instrument) || item.Instrument <= 0 ||
      !Number.isSafeInteger(item.RecordDate) || !item.UUID || typeof item.UUID !== 'string' ||
      typeof item.ID !== 'string' || !item.ID.trim() ||
      !Object.keys(labels).some((code) => item.DocType === `(${code}) ${labels[code]}`))
    throw new Error('Invalid Hillsborough mortgage record')
}

/** @param {HillsboroughRecord} item @param {string} capturedAt @param {object} request */
function indexRow(item, capturedAt, request) {
  validateRecord(item)
  const instrumentNumber = String(item.Instrument)
  const match = /^\(([A-Z0-9]+)\)\s*(.*)$/.exec(item.DocType)
  return {
    schemaVersion: 'elephant.mortgage-index.v1',
    state: 'FL',
    county: 'hillsborough',
    instrumentNumber,
    requestIdentifier: `hillsborough-or:${instrumentNumber}`,
    recordDate: easternDate(item.RecordDate * 1000),
    book: item.BookNum?.toString() ?? null,
    page: item.PageNum?.toString() ?? null,
    bookType: item.BookType ?? null,
    pageCount: Number.isInteger(item.PageCount) ? item.PageCount : null,
    docTypeCode: match?.[1] ?? null,
    docType: match?.[2] ?? item.DocType ?? null,
    grantors: Array.isArray(item.PartiesOne) ? item.PartiesOne : [],
    grantees: Array.isArray(item.PartiesTwo) ? item.PartiesTwo : [],
    consideration: Number.isFinite(item.SalesPrice) && item.SalesPrice > 0 ? item.SalesPrice : null,
    legalDescriptions: item.Legal ? [item.Legal] : [],
    source: {
      vendor: 'hillsclerk-ori',
      documentKey: item.ID ?? null,
      uuid: item.UUID ?? null,
      capturedAt,
      record: { type: 'application/json', text: JSON.stringify(item), url: searchUrl, request },
    },
  }
}

/** @param {CliListInput} input */
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).some((key) => key !== 'docTypes') ||
      (params?.docTypes != null && !Array.isArray(params.docTypes)))
    throw new Error('Only docTypes may be supplied to list')
  const docTypes = params?.docTypes
  const codes = docTypes?.length ? docTypes : Object.keys(labels)
  const DocType = codes.map((code) => {
    if (!Object.hasOwn(labels, code)) throw new Error('Unknown Hillsborough document type')
    return `(${code}) ${labels[code]}`
  })
  const query = {
    DocType,
    RecordDateBegin: usDate(from),
    RecordDateEnd: usDate(to),
  }
  const { status, body } = await tools.http.request({
    url: searchUrl,
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(query),
  })
  if (status !== 200) throw new Error(`Hillsborough search HTTP ${status}`)
  const incomplete = { rows: [], truncated: true, portalTotal: null }
  /** @type {{Success:boolean;Truncated?:unknown;ResultList:HillsboroughRecord[]}} */
  let data
  try {
    data = JSON.parse(body.toString())
  } catch (error) {
    if (/^\s*\{/.test(body.toString())) return incomplete
    throw error
  }
  if (!data.Success || !Array.isArray(data.ResultList))
    throw new Error('Hillsborough search failed')
  const capturedAt = new Date().toISOString()
  const request = {
    method: 'POST',
    url: searchUrl,
    headers: { 'content-type': 'application/json' },
    json: query,
  }
  const rows = data.ResultList.map((item) => {
    const row = indexRow(item, capturedAt, request)
    if (row.recordDate < from || row.recordDate > to || !DocType.includes(item.DocType))
      throw new Error('Clerk returned an out-of-range record')
    return row
  })
  return { rows, portalTotal: null, truncated: data.Truncated != null }
}

// The clerk rotates ID on every search. Resolve the instrument again and use the
// new ID for the PDF. Neither the listed text nor any caller metadata is a capture.
export async function fetch({ input: row, params, tools }) {
  if (!tools.capture) throw new Error('fetch needs the CLI capture tools')
  const number = Number(row.instrumentNumber)
  if (Object.keys(params ?? {}).length || row.schemaVersion !== 'elephant.mortgage-index.v1' ||
      row.state !== 'FL' || row.county !== 'hillsborough' || row.source?.vendor !== 'hillsclerk-ori' ||
      row.requestIdentifier !== `hillsborough-or:${number}` ||
      !Number.isSafeInteger(number) || number <= 0 || String(number) !== row.instrumentNumber)
    throw new Error('Expected a listed Hillsborough mortgage')
  const reply = await tools.http.request({
    url: searchUrl,
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ Instrument: [number] }),
  })
  if (reply.status !== 200) throw new Error(`Hillsborough lookup HTTP ${reply.status}`)
  const data = JSON.parse(reply.body.toString())
  if (data.Success !== true || data.Truncated || !Array.isArray(data.ResultList) ||
      data.ResultList.length !== 1)
    throw new Error('Expected one clerk result for this instrument')
  const item = data.ResultList[0]
  validateRecord(item)
  const expected = indexRow(item, row.source.capturedAt, row.source.record?.request)
  // Reject stale or enriched selectors. Compare the stable listed fields only.
  const listed = JSON.parse(row.source.record.text)
  if (item.Instrument !== number || row.source.uuid !== item.UUID ||
      row.source.documentKey !== listed.ID ||
      Object.keys(row).some((key) => !Object.hasOwn(expected, key)) ||
      Object.keys(expected).some((key) => key !== 'source' &&
        JSON.stringify(row[key]) !== JSON.stringify(expected[key])) ||
      Object.keys(item).some((key) => key !== 'ID' &&
        JSON.stringify(item[key]) !== JSON.stringify(listed[key])))
    throw new Error('Listed mortgage disagrees with clerk lookup')

  const url = root + 'OverlayWatermark/api/Watermark/' + encodeURIComponent(item.ID)
  const response = await tools.http.request({ url })
  if (response.status === 404 || response.status === 410)
    throw new Error(`missing: Clerk PDF HTTP ${response.status}`)
  if (response.status !== 200 || response.body.subarray(0, 5).toString() !== '%PDF-')
    throw new Error(`Expected clerk PDF, got HTTP ${response.status}`)
  await tools.capture.save('index-record', reply)
  await tools.capture.save('document', response)
}
