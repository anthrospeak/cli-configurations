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
  if (params.disclaimerApproved !== true)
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
  if (raw != null && typeof raw !== 'string') throw Error('Expected request identifier as a string')
  const instrument = input.instrument ?? (instrumentPattern.test(raw) ? raw : undefined)
  const requested = input.parcel_id ?? input.parcel?.parcel_identifier ?? (instrument ? undefined : raw)
  if (
    instrument !== undefined &&
    (typeof instrument !== 'string' || !instrumentPattern.test(instrument))
  )
    throw Error('Expected a ten digit Volusia instrument number')
  if (requested !== undefined && typeof requested !== 'string')
    throw Error('Expected parcel ID as a string')
  const parcel = requested?.toUpperCase().replace(/-/g, '')
  if ((!instrument && !parcel) || (parcel !== undefined && !parcelPattern.test(parcel)))
    throw Error('Supply a Volusia parcel ID or instrument number')

  const entries = await search(tools, params, instrument ? { instrument } : { parcel })
  if (entries.size !== 1)
    throw Error('Expected one distinct mortgage. Specify the instrument number for this parcel.')
  const [[number, token]] = entries
  if (instrument && instrument !== number) throw Error('Wrong instrument in Clerk index')
  const { res, $ } = await page(tools, 'view_details.aspx?ID=' + token)
  if (
    $('#instr').text().trim() !== number ||
    $('#DocType').text().trim() !== 'MORTGAGE' ||
    $('#DocStatus').text().trim() !== 'VERIFIED'
  )
    throw Error('Unverified or mismatched mortgage')
  const id = $('#parcel').text().trim().toUpperCase().replace(/-/g, '')
  if (!parcelPattern.test(id) || (parcel && id !== parcel))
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
  const report = await tools.http.get(vcpa + '/parcel/export/?altkey=' + keys[0] + '&report=appraiser')
  if (report.status !== 200) throw Error('VCPA report HTTP ' + report.status)
  const card = tools.cheerio.load(report.text())
  if (card('strong:contains("Parcel ID:")').first().parent().next().text().trim() !== id)
    throw Error('Clerk and VCPA parcel mismatch')
  await tools.capture.save('mortgage', res)
  await tools.capture.save('appraiser', report)
}
