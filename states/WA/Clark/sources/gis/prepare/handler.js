function selector(input, params) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^(?:011-)?[1-9]\d{0,8}$/.test(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Supply only Clark parcel_id as text')
  return input.parcel_id.replace(/^011-/, '')
}
const url = 'https://gis.clark.wa.gov/gishome/property/'
const query = (id) => ({ pid: ['FindSN'], account: [id] })
const clean = (s) => s.replace(/\s+/g, ' ').trim()
function account($, id) {
  const field = (label) => {
    const cells = $('td.picBasicInfo1').filter((_, el) => clean($(el).text()).startsWith(label + ':'))
    if (cells.length !== 1) throw Error('Missing or duplicate ' + label)
    return clean(cells.find('span.picBasicInfo2').first().text())
  }
  if (field('Property Identification Number') !== id || !/^[1-9]\d{0,8}$/.test(id))
    throw Error('Wrong Clark account')
  const site = field('Site Address').replace(/\s*\(\s*Situs Addresses\s*\)$/, '')
  const detail = $('td.picBasicInfo1').filter((_, el) =>
    clean($(el).text()).startsWith('Property Site Address'),
  )
  if (!site || detail.length !== 1 || clean(detail.find('span.picBasicInfo2').text()) !== site)
    throw Error('Conflicting site addresses')
  return site
}
async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const r = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(id) })
  if (r.status !== 200) throw Error('Clark PIC HTTP ' + r.status)
  const body = r.text()
  if (/__RequestVerificationToken|sessionid|csrf|auth_token|access_token|api_key|captcha/i.test(body))
    throw Error('Unexpected session or restricted page')
  account(tools.cheerio.load(body), id)
  await tools.capture.save('account', r)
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
