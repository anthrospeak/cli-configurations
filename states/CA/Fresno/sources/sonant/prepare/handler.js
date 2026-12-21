const base = 'https://sonant.fresnocountyca.gov/paymentapplication/'
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    typeof id !== 'string' ||
    !/^(?!00000000)\d{8}[A-Z]{0,2}$/.test(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only a Fresno parcel_id string')
  const welcome = await tools.http.get(base)
  if (welcome.status !== 200 || !welcome.text().includes('Start Search'))
    throw Error('Fresno tax welcome page unavailable')
  const url = base + 'Search.aspx'
  const search = await tools.http.get(url)
  const form = tools.cheerio.load(search.text())
  if (search.status !== 200 || !form('#PropertyTypeSecured').length)
    throw Error('Public secured search unavailable')
  const data = { PropertyType: 'on' }
  for (const key of ['__VIEWSTATE', '__VIEWSTATEGENERATOR', '__EVENTVALIDATION']) {
    data[key] = form('#' + key).val()
    if (!data[key]) throw Error('Missing Fresno search form')
  }
  // The form requests the eight numeric digits. Check the entire returned APN including its suffix.
  for (const [key, value] of Object.entries({
    parcelnumber1: id.slice(0, 3),
    parcelnumber2: id.slice(3, 6),
    parcelnumber3: id.slice(6, 8),
    subnumber: '',
    SelectedPropertyType: 'Secured',
    Submit: 'Submit',
  }))
    data['ctl00$MainContent$' + key] = value
  const results = await tools.http.request({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: Object.entries(data)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  const $ = tools.cheerio.load(results.text())
  const buttons = $('input[value="View Tax Info"]').filter((_, el) =>
    $(el).attr('onclick')?.includes("='SecuredDetails.aspx?"),
  )
  if (results.status !== 200 || buttons.length !== 1)
    throw Error('Expected one annual secured bill')
  const detail =
    /^window\.location='SecuredDetails\.aspx\?id=(\d+)&PropertyType=1&hmat=([A-F0-9]{32})'$/.exec(
      buttons.attr('onclick'),
    )
  if (!detail) throw Error('Unexpected secured bill link')
  // Only save the public annual statement. Do not capture the form POST, results or cookies.
  const res = await tools.http.request({
    url: base + 'SecuredDetails.aspx',
    method: 'GET',
    multiValueQueryString: { id: [detail[1]], PropertyType: ['1'], hmat: [detail[2]] },
  })
  const bill = tools.cheerio.load(res.text())
  const ids =
    bill('body')
      .text()
      .match(/\b\d{3}-\d{3}-\d{2}[A-Z]{0,2}\b/g) || []
  if (
    res.status !== 200 ||
    !bill('body').text().includes('SECURED PROPERTY TAX DETAILS') ||
    ids.length !== 3 ||
    ids.some((v) => v.replace(/-/g, '') !== id) ||
    /sessionid|set-cookie|access_token|verificationtoken|client_secret|password|api[_-]?key/i.test(
      res.text(),
    )
  )
    throw Error('Unavailable or mismatched secured tax bill')
  await tools.capture.save('bill-' + id.toLowerCase(), res)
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
