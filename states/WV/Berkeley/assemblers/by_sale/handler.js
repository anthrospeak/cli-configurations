const reportUrl = 'https://mapwv.gov/Assessment/Detail/'
function check(ok, code) {
  if (!ok) throw new EvidenceError(code)
}
class EvidenceError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}
// CLI 2.11 canonicalizes the request path without its trailing slash.
function pid(request) {
  const q = request?.multiValueQueryString,
    id = q?.PID?.[0]
  check(
    request?.method === 'GET' &&
      request.url === reportUrl.slice(0, -1) &&
      Object.keys(request).length === 3 &&
      Array.isArray(q?.PID) &&
      q.PID.length === 1 &&
      Object.keys(q).length === 1 &&
      typeof id === 'string' &&
      /^02\d{2}[0-9A-Z]{4}\d{8}0000$/.test(id),
    'INVALID_REQUEST',
  )
  return id
}
function transfer(raw) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  check(m, 'INVALID_SALE_DATE')
  const date = [m[3], m[1].padStart(2, '0'), m[2].padStart(2, '0')].join('-')
  check(
    Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().slice(0, 10) === date &&
      date > '1800-01-01' &&
      date <= new Date().toISOString().slice(0, 10) &&
      !['1900-01-01', '1970-01-01', '1899-12-30'].includes(date),
    'INVALID_SALE_DATE',
  )
  return date
}
// Sales History has one sale link. Split the report without altering a capture.
// Only use the date for local scheduling. It is not an instrument identifier.
export async function assemble({ dataset, sources, tools, emit }) {
  check(dataset.id === 'events', 'INVALID_DATASET')
  for (const input of sources.mapwv) {
    const [c] = input.captures
    check(
      input.captures.length === 1 && c.name === 'report',
      'INVALID_CAPTURE_SET',
    )
    const id = pid(c.request)
    check(
      input.key === id &&
        (!input.source_http_request || pid(input.source_http_request) === id) &&
        (input.request_identifier == null || input.request_identifier === id) &&
        (input.parcel == null || input.parcel.parcel_identifier === id),
      'INVALID_INPUT_ID',
    )
    const html = tools.readText(c)
    const roots = [
      ...html.matchAll(
        /<td\b[^>]*>Root PID<\/td>\s*<td\b[^>]*>([^<]+)<\/td>/gi,
      ),
    ]
    check(roots.length === 1 && roots[0][1] === id, 'PID_CONFLICT')
    const bodies = [
      ...html.matchAll(
        /<thead>\s*<tr>\s*<th\b[^>]*>Sale Date<\/th>([\s\S]*?)<\/thead>\s*<tbody>([\s\S]*?)<\/tbody>/gi,
      ),
    ]
    check(
      bodies.length <= 1 &&
        (!html.includes('Sale Date') || bodies.length === 1),
      'INVALID_SALES_TABLE',
    )
    if (bodies.length)
      check(
        [...bodies[0][1].matchAll(/<th\b[^>]*>([^<]*)<\/th>/gi)]
          .map((m) => m[1].trim())
          .join('|') === 'Price|Sale Type|Source Code|Validity Code|Book|Page',
        'INVALID_SALES_COLUMNS',
      )
    const dates = new Set()
    if (bodies.length) {
      const rows = bodies[0][2].trim().split(/<\/tr>/i)
      check(rows.pop() === '', 'INVALID_SALES_TABLE')
      for (const row of rows) {
        const matched = /^\s*<tr\b[^>]*>\s*<td\b[^>]*>([^<]+)<\/td>/i.exec(row)
        check(
          matched && (row.match(/<td\b/gi) || []).length === 7,
          'INVALID_SALE_ROW',
        )
        const date = transfer(matched[1].trim())
        check(!dates.has(date), 'AMBIGUOUS_SALE_DATE')
        dates.add(date)
      }
    }
    for (const record_key of dates.size
      ? [...dates].sort().map((date) => id + '_' + date)
      : [id])
      await emit({
        record_key,
        parcel: { parcel_identifier: id },
        captures: [{ name: 'report', from: c }],
      })
  }
}
