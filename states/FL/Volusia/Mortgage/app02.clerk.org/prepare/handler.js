// Only run after the operator has reviewed and approved the Volusia Clerk agreement.
const clerk = 'https://app02.clerk.org/or_m/'
const vcpa = 'https://vcpa.vcgov.org'
const prefix = 'ctl00$ContentPlaceHolder1$'
const parcelPattern = /^\d{4}[A-Z0-9]{8}$/
const instrumentPattern = /^\d{10}$/

async function page(tools, path, data) {
  const url = clerk + path
  const res = data
    ? await tools.http.request({
        url,
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: Object.entries(data)
          .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
          .join('&'),
      })
    : await tools.http.get(url)
  if (res.status !== 200) throw Error('Volusia Clerk HTTP ' + res.status)
  return { res, $: tools.cheerio.load(res.text()) }
}

function fields($) {
  const data = {}
  $('input[type=hidden][name],input[type=text][name]').each((_, el) => {
    data[$(el).attr('name')] = $(el).attr('value') || ''
  })
  if (!data.__VIEWSTATE || !data.__EVENTVALIDATION) throw Error('Missing Clerk WebForms state')
  data.clientScreenSize = 'lg'
  return data
}

async function search(tools, params, filters) {
  if (params?.disclaimerApproved !== true || Object.keys(params).length !== 1)
    throw Error('Volusia Clerk requires explicit params.disclaimerApproved === true')
  const home = await page(tools, 'Default.aspx')
  if (home.$('#accept').attr('value') !== 'Accept') throw Error('Unexpected Clerk landing page')
  await page(tools, 'Default.aspx', { ...fields(home.$), [prefix + 'accept']: 'Accept' })
  let { $ } = await page(tools, 'inquiry.aspx')
  let type
  $('#doctype option').each((_, el) => {
    if ($(el).text().trim() === 'MORTGAGE') type = $(el).attr('value')
  })
  if (!type) throw Error('Missing Clerk mortgage filter')
  const results = new Map()
  let target = prefix + 'search'
  let previous
  let expanded = false
  for (;;) {
    const data = { ...fields($), __EVENTTARGET: target, __EVENTARGUMENT: '' }
    if ($('#MaxRows').length) data[$('#MaxRows').attr('name')] = '500'
    for (const [key, value] of Object.entries({ nameType: 'BOTH', doctype: type, ...filters }))
      data[prefix + key] = value
    $ = (await page(tools, 'inquiry.aspx', data)).$
    const rows = $('#Grid [id="instr_num"]')
    if (!rows.length) {
      if (!previous && /no data was returned/i.test($('#emptyDataText').text())) break
      throw Error('Missing Clerk results grid')
    }
    const next = $('#Grid a:contains("Next")').attr('href')
    // A Next postback advances by the submitted page size. Re-run the search
    // on the first page before paging, so expanding the grid never skips rows.
    if (next && !expanded) {
      expanded = true
      continue
    }
    const signature = rows.text()
    if (signature === previous) throw Error('Clerk pagination stalled')
    previous = signature
    rows.each((_, el) => {
      const instrument = $(el).text().trim()
      const tr = $(el).closest('tr')
      const type = tr.find('[id="HyperLink1"]').attr('data-content')
      const token = ($(el).attr('onclick') || '').match(/selectRow\('([a-f0-9]+)'/i)?.[1]
      if (!token || !instrumentPattern.test(instrument) || type !== 'MORTGAGE')
        throw Error('Unexpected Clerk mortgage index row')
      results.set(instrument, token)
    })
    if (!next) break
    target = next.match(/__doPostBack\('([^']+)'/)?.[1]
    if (!target) throw Error('Missing Clerk paging control')
  }
  return results
}

export async function list({ from, to, params, tools }) {
  const format = (date) => date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4)
  const found = await search(tools, params, { fromDateTxt: format(from), toDateTxt: format(to) })
  // The grid has one row per indexed name. Return each instrument once.
  return [...found.keys()].map((instrument) => ({ instrument, request_identifier: instrument }))
}

export async function fetch({ input, params, tools }) {
  const raw = input.request_identifier
  const instrument = input.instrument ?? raw
  if (
    Object.keys(input).some((key) => !['instrument', 'request_identifier'].includes(key)) ||
    typeof instrument !== 'string' ||
    !instrumentPattern.test(instrument) ||
    (raw !== undefined && raw !== instrument) ||
    ('instrument' in input && input.instrument !== instrument)
  )
    throw Error('Supply one Volusia mortgage instrument without property hints')

  const entries = await search(tools, params, { instrument })
  if (entries.size !== 1 || !entries.has(instrument)) throw Error('Wrong instrument in Clerk index')
  const token = entries.get(instrument)
  const { res, $ } = await page(tools, 'view_details.aspx?ID=' + token)
  if (
    ['instr', 'DocType', 'DocStatus', 'parcel', 'Date'].some(
      (key) => $('[id="' + key + '"]').length !== 1,
    ) ||
    $('#instr').text().trim() !== instrument ||
    $('#DocType').text().trim() !== 'MORTGAGE' ||
    $('#DocStatus').text().trim() !== 'VERIFIED'
  )
    throw Error('Unverified or mismatched mortgage')
  const parcel = $('#parcel').text().trim().toUpperCase()
  const id = parcel.replace(/-/g, '')
  if (!parcelPattern.test(parcel) && !/^\d{4}-[A-Z0-9]{2}-[A-Z0-9]{2}-[A-Z0-9]{4}$/.test(parcel))
    throw Error('Expected one matching parcel in the Clerk record')

  const lookup = await tools.http.request({
    method: 'POST',
    url: vcpa + '/api/search/real-property',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'search%5Bvalue%5D=' + id + '&draw=1&length=10&start=0',
  })
  if (lookup.status !== 200) throw Error('VCPA lookup HTTP ' + lookup.status)
  const keys = [
    ...new Set(
      lookup
        .json()
        .data.filter((row) => row.parcel === id)
        .map((row) => row.altkey),
    ),
  ]
  if (keys.length !== 1 || !/^\d{7}$/.test(keys[0])) throw Error('No unique VCPA parcel match')
  const report = await tools.http.get(
    vcpa + '/parcel/export/?altkey=' + keys[0] + '&report=appraiser',
  )
  if (report.status !== 200) throw Error('VCPA report HTTP ' + report.status)
  const card = tools.cheerio.load(report.text())
  for (const [label, expected] of [
    ['Parcel ID:', id],
    ['Alternate Key:', String(keys[0])],
  ]) {
    const match = card('strong').filter((_, el) => card(el).text().trim() === label)
    if (match.length !== 1 || match.parent().next().text().trim() !== expected)
      throw Error('Clerk and VCPA report mismatch')
  }
  await tools.capture.save('mortgage', res)
  await tools.capture.save('appraiser', report)
}
