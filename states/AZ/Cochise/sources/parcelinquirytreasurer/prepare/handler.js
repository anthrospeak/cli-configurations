// The Treasurer appends a suffix slot and a check digit to the assessor APN.
const host = 'https://parcelinquirytreasurer.cochise.az.gov'
const valid = (id) => typeof id === 'string' && /^[1-9]\d{7}[A-Z]?$/.test(id)
const request = (path, id, year) => ({
  method: 'GET',
  url: host + path,
  multiValueQueryString: { parcelNumber: [id], ...(year ? { taxYear: [year] } : {}) },
})
function text(html) {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
}
function rows(html) {
  const table = html.match(/<tbody\b[^>]*>([\s\S]*?)<\/tbody>/gi)
  if (table?.length !== 1) throw Error('Missing or ambiguous Treasurer table')
  return Array.from(table[0].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), (m) =>
    Array.from(m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), (cell) => text(cell[1])),
  )
}
function summary(html, id) {
  const parcel = /<title>Tax Summary - (\d{3}-\d{2}-\d{3}[0A-Z]\d)<\/title>/.exec(html)?.[1]
  const number = parcel?.replaceAll('-', '')
  if (
    !valid(id) ||
    number?.slice(0, -1) !== id.padEnd(9, '0') ||
    !text(html).includes('Parcel # Tax Year Status Billed Int/Fees Tax Paid Due')
  )
    throw Error('Unexpected summary or parcel')
  const history = rows(html)
  if (
    !history.length ||
    history.length > 10 ||
    !text(html).includes('1 - ' + history.length + ' of ' + history.length + ' items') ||
    new Set(history.map((r) => r[1])).size !== history.length
  )
    throw Error('Missing, duplicated or incomplete tax years')
  for (const r of history) {
    if (
      r.length !== 7 ||
      r[0] !== parcel ||
      !/^20\d\d$/.test(r[1]) ||
      !/^\$[\d,]+\.\d\d$/.test(r[3]) ||
      !html.includes('/Reporting/TaxBill?parcelNumber=' + number + '&amp;taxYear=' + r[1] + '"')
    )
      throw Error('Missing bill or conflicting tax year')
  }
  return { history, number, parcel }
}
function check(html, kind, parcel, year) {
  if (kind === 'bill') {
    if (
      !html.includes('COCHISE COUNTY PROPERTY TAX STATEMENT ' + year) ||
      !text(html).includes('Parcel #: ' + parcel + ' Roll #:') ||
      !html.includes('Situs Address:')
    )
      throw Error('Bill does not match the parcel and year')
  } else if (
    !html.includes('<title>Valuations - ' + parcel + '</title>') ||
    !html.match(/id="taxYear"[^>]*value="(\d{4})"/)?.[1] ||
    html.match(/id="taxYear"[^>]*value="(\d{4})"/)[1] !== year
  )
    throw Error('Wrong valuation parcel or tax year')
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params ?? {}).length)
    throw Error('Only parcel_id accepted')
  async function get(req) {
    const r = await tools.http.request(req)
    if (r.status !== 200) throw Error('Treasurer HTTP ' + r.status)
    if (/__RequestVerificationToken|sessionid|access_token|captcha/i.test(r.text()))
      throw Error('Unexpected protected response')
    return r
  }
  const page = await get(request('/Parcel/TaxSummary', id))
  const { history, number, parcel } = summary(page.text(), id)
  await tools.capture.save('summary', page)
  for (const [, year] of history) {
    for (const [kind, path] of [
      ['bill', '/Reporting/TaxBill'],
      ['values', '/Parcel/Valuations'],
    ]) {
      await new Promise((resolve) => setTimeout(resolve, 1250))
      const r = await get(request(path, number, year))
      check(r.text(), kind, parcel, year)
      await tools.capture.save(kind + year, r)
    }
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
