// City of Milwaukee WebPro. Exact tax key search, then its one public card.
// Do not request summary, mailing or owner details.
const cityBase = 'https://assessments.milwaukee.gov/'
const pages = { search: 'SearchResults', values: 'g_previous', sales: 'g_sales' }
function webRequest(name, key) {
  return {
    method: 'GET',
    url: cityBase + pages[name] + '.asp',
    multiValueQueryString:
      name === 'search' ? { SearchParcel: [key] } : { AccountNumber: [key], Card: ['1'] },
  }
}
function account($, id) {
  const rows = $('#T1 tbody tr')
  const a = rows.find('td:first-child a')
  const m = /^Summary\.asp\?AccountNumber=(\d+)&Card=1$/.exec(a.attr('href') || '')
  if (
    rows.length !== 1 ||
    a.length !== 1 ||
    a.text().trim() !== id ||
    !m ||
    rows.find('td').length !== 10 ||
    $('#T1 th').first().text().trim() !== 'Taxkey' ||
    $('#T1 th').eq(1).text().trim() !== 'Location'
  )
    return null
  return m[1]
}
function historyPage($, name, key) {
  const title = name === 'sales' ? 'Sales history' : 'Previous assessments'
  const links = $('a[href]')
    .toArray()
    .map((el) => $(el).attr('href'))
    .filter((s) => /^summary\.asp\?/i.test(s))
  return (
    $('h1').text().trim() === title &&
    links.length === 1 &&
    links[0].toLowerCase() === 'summary.asp?accountnumber=' + key + '&card=1'
  )
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {}),
    id = input?.[keys[0]]
  if (
    Array.isArray(input) ||
    keys.length !== 1 ||
    !['request_identifier', 'parcel_id'].includes(keys[0]) ||
    typeof id !== 'string' ||
    !/^\d{10}$/.test(id) ||
    /^0+$/.test(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('INVALID_TAX_KEY')
  let key
  for (const name of ['search', 'values', 'sales']) {
    const r = await tools.http.request(webRequest(name, name === 'search' ? id : key))
    if (r.status !== 200) throw Error('WEBPRO_HTTP_ERROR')
    const $ = tools.cheerio.load(r.text())
    if (name === 'search') {
      key = account($, id)
      if (!key) throw Error('AMBIGUOUS_TAX_KEY')
    } else if (!historyPage($, name, key)) throw Error('WRONG_PROPERTY_HISTORY')
    await tools.capture.save(name, r)
  }
}
