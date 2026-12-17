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

/** @param {HillsboroughRecord} item @param {string} capturedAt */
function indexRow(item, capturedAt) {
  const instrumentNumber = String(item.Instrument ?? '').trim()
  if (!instrumentNumber || !Number.isFinite(item.RecordDate))
    throw new Error('Invalid clerk record')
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
    },
  }
}

/** @param {CliListInput} input */
export async function list({ from, to, params, tools }) {
  const window = { from, to }
  const docTypes = params?.docTypes
  const codes = docTypes?.length ? docTypes : Object.keys(labels)
  const DocType = codes.map((code) => {
    if (!Object.hasOwn(labels, code)) throw new Error('Unknown Hillsborough document type')
    return `(${code}) ${labels[code]}`
  })
  const query = {
    DocType,
    RecordDateBegin: usDate(window.from),
    RecordDateEnd: usDate(window.to),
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
  const rows = data.ResultList.map((item) => indexRow(item, capturedAt))
  return { rows, portalTotal: null, truncated: data.Truncated != null }
}

/**
 * Saves the clerk's PDF as the capture "document". Throws on any failure: "missing: ..."
 * when the clerk says the document is gone, anything else is worth retrying.
 * @param {CliFetchInput<{source:{documentKey?:string|null}}>} input
 */
export async function fetch({ input: row, tools }) {
  if (!tools.capture) throw new Error('fetch needs the CLI capture tools')
  const instrument = Number(row.instrumentNumber)
  if (!Number.isSafeInteger(instrument)) throw new Error('missing: Invalid clerk instrument')
  // The clerk's own record of this one mortgage: its answer to a search for the instrument alone.
  const record = await tools.http.request({
    url: searchUrl,
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ Instrument: [instrument] }),
  })
  if (record.status !== 200) throw new Error(`Hillsborough search HTTP ${record.status}`)
  const found = JSON.parse(record.body.toString()).ResultList
  if (!Array.isArray(found) || found.length !== 1 || found[0].Instrument !== instrument)
    throw new Error('missing: The clerk no longer lists this instrument')
  const key = found[0].ID
  if (!key) throw new Error('missing: No clerk document key')
  const sourceUrl = root + 'OverlayWatermark/api/Watermark/' + encodeURIComponent(key)
  let response
  try {
    response = await tools.http.request({ url: sourceUrl })
  } catch (error) {
    throw new Error('Clerk PDF request failed', { cause: error })
  }
  const { status, body } = response
  if (status === 404 || status === 410) throw new Error(`missing: Clerk PDF HTTP ${status}`)
  if (status !== 200 || body.subarray(0, 5).toString() !== '%PDF-')
    throw new Error(`Expected clerk PDF, got HTTP ${status}`)
  await tools.capture.save('document', response)
  await tools.capture.save('index-record', record)
}
