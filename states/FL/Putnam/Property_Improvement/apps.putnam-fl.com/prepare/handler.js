const url = 'https://apps.putnam-fl.com/bocc/pds/Permits.html'
const clean = (s) =>
  String(s ?? '')
    .replace(/&nbsp;?/gi, ' ')
    .replace(/&amp;/g, '&')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
function valid(day) {
  return (
    typeof day === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}
function report(html) {
  if (
    !/<title>Putnam County New Permits Listing\s*<\/title>/i.test(html) ||
    !/<\/html>\s*$/i.test(html)
  )
    throw Error('Not a complete Putnam permit listing')
  const permits = new Map(),
    dates = new Set()
  const groups = html.matchAll(
    /<h2>New Permits For (\d\d)\/(\d\d)\/(20\d\d) - Posted at 6PM Daily<\/h2>\s*<table class="tab">([\s\S]*?)<\/table>/gi,
  )
  for (const [, mm, dd, yyyy, body] of groups) {
    const day = yyyy + '-' + mm + '-' + dd
    if (!valid(day) || dates.has(day)) throw Error('Invalid or repeated report date')
    dates.add(day)
    const headers = Array.from(body.matchAll(/<th>([^<]+)<\/th>/gi), (m) => clean(m[1]))
    if (
      headers.join('|') !== 'Permit #|Project Location|Permit Type|Description of Work|Contractor'
    )
      throw Error('Unexpected permit columns')
    for (const [, tr] of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
      if (tr.includes('<th>')) continue
      const fields = Array.from(tr.matchAll(/<td>([^<]*)<\/td>/gi), (m) => clean(m[1]))
      const [number, location, type, description, contractor] = fields
      if (
        fields.length !== 5 ||
        !/^[1-9]\d{6}$/.test(number) ||
        permits.has(number) ||
        !location ||
        !type
      )
        throw Error('Invalid or duplicate permit')
      permits.set(number, { number, day, location, type, description, contractor })
    }
  }
  if (
    !dates.size ||
    dates.size !== html.match(/<h2>/gi)?.length ||
    permits.size * 5 !== html.match(/<td\b/gi)?.length ||
    permits.size + dates.size !== html.match(/<tr\b/gi)?.length
  )
    throw Error('Incomplete permit table')
  return { permits, dates }
}
async function download(tools) {
  const response = await tools.http.get(url)
  if (response.status !== 200) throw Error('Permit listing HTTP ' + response.status)
  return { ...report(response.text()), response }
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || !valid(from) || !valid(to) || from > to)
    throw Error('Expected inclusive report dates only')
  const { permits, dates } = await download(tools)
  const days = [...dates].sort()
  if (from < days[0] || to > days.at(-1)) throw Error('Outside the published report window')
  const rows = []
  for (const p of permits.values()) {
    if (p.day >= from && p.day <= to)
      rows.push({ request_identifier: p.number, report_date: p.day })
  }
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input ?? {})
      .sort()
      .join() !== 'report_date,request_identifier' ||
    typeof input.request_identifier !== 'string' ||
    !/^[1-9]\d{6}$/.test(input.request_identifier) ||
    !valid(input.report_date)
  )
    throw Error('Expected only the listed permit row')
  const { permits, response } = await download(tools)
  const p = permits.get(input.request_identifier)
  if (!p || p.day !== input.report_date) throw Error('Permit not in that daily report')
  await tools.capture.save('report', response)
}
