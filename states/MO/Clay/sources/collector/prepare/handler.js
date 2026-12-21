function parcel(input, params) {
  const pin = input?.parcel_id
  if (
    typeof pin !== 'string' ||
    !/^(?!000)\d{14}$/.test(pin) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only a Clay real estate parcel_id string')
  return pin
}
const base = 'https://collector.claycountymo.gov/'
function receipts(html, pin) {
  const refs = [
    ...html.matchAll(
      /href="receipt\.php\?parcel_number=(\d+)(?:&amp;|&)receipt_number=(\d+)"[^>]*>\s*(\d+)\s*<\/a>/gi,
    ),
  ]
  if (
    refs.length !== (html.match(/href="receipt\.php\?/gi) || []).length ||
    refs.some(([, p, n, label]) => p !== pin || n !== label)
  )
    throw Error('Invalid receipt references')
  return [...new Set(refs.map((r) => r[2]))]
}
async function acquireParcel({ input, params, tools }) {
  const pin = parcel(input, params)
  async function read(name, path, more = {}) {
    const res = await tools.http.request({
      url: base + path,
      method: 'GET',
      multiValueQueryString: { parcel_number: [pin], ...more },
    })
    if (res.status !== 200) throw Error('Collector HTTP ' + res.status)
    const body = res.text()
    if (
      !body.includes(pin) ||
      /sessionid|nonce=|csrf|token|password|set-cookie|bearer |api[_-]?key/i.test(
        body,
      )
    )
      throw Error('Unverified collector response')
    await tools.capture.save(name, res)
    return body
  }
  const html = await read('parcel', 'parcel.php')
  if (
    !html.includes('Parcel Detail for ' + pin) ||
    !html.includes('Situs Address')
  )
    throw Error('Missing collector parcel')
  for (const n of receipts(html, pin))
    await read('receipt' + n, 'receipt.php', { receipt_number: [n] })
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
