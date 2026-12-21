import { createHash } from 'crypto'

// Only run after the operator has reviewed and approved the Volusia Clerk agreement.
const clerk = 'https://app02.clerk.org/or_m/'
const prefix = 'ctl00$ContentPlaceHolder1$'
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
  const notice = home.$('#disclaimer-para').text().replace(/\s+/g, ' ').trim()
  if (
    createHash('sha256').update(notice).digest('hex') !==
    '5ea4bb9cf9d3ea51a777fb115e72ed354b18df56c283f1f4eaca8eaee117cd1d'
  )
    throw Error('Volusia Clerk agreement changed. Review before accepting')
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
  for (const day of [from, to]) {
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
      !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day
    )
      throw Error('Expected valid Volusia search dates')
  }
  if (from > to) throw Error('Reversed Volusia date range')
  const format = (date) => date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4)
  const found = await search(tools, params, { fromDateTxt: format(from), toDateTxt: format(to) })
  // The grid has one row per indexed name. Return each instrument once.
  return [...found.keys()].map((instrument) => ({ instrument, request_identifier: instrument }))
}

export async function fetch({ input, params, tools }) {
  const instrument = input.instrument
  if (
    Object.keys(input).length !== 2 ||
    typeof instrument !== 'string' ||
    !instrumentPattern.test(instrument) ||
    input.request_identifier !== instrument
  )
    throw Error('Expected an unchanged Volusia mortgage list row')

  const entries = await search(tools, params, { instrument })
  if (entries.size !== 1 || !entries.has(instrument)) throw Error('Wrong instrument in Clerk index')
  const token = entries.get(instrument)
  const { res, $ } = await page(tools, 'view_details.aspx?ID=' + token)
  if (
    ['instr', 'DocType', 'DocStatus', 'Date', 'lbl_numPages', 'viewPDF'].some(
      (key) => $('[id="' + key + '"]').length !== 1,
    ) ||
    $('#instr').text().trim() !== instrument ||
    $('#DocType').text().trim() !== 'MORTGAGE' ||
    $('#DocStatus').text().trim() !== 'VERIFIED'
  )
    throw Error('Unverified or mismatched mortgage')
  const href = $('#viewPDF').attr('href') || ''
  const pdf = /"(viewImage\.aspx\?ID=[a-f0-9]+&t=r&f=p&n=([1-9]\d*))"/i.exec(href)
  if (!pdf || pdf[2] !== $('#lbl_numPages').text().trim())
    throw Error('Missing or mismatched Volusia mortgage PDF link')
  let document = await tools.http.request({
    method: 'POST',
    url: clerk + pdf[1],
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: Object.entries({ ...fields($), __EVENTTARGET: 'viewPDF', __EVENTARGUMENT: '' })
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  for (
    let retry = 0;
    retry < 5 && document.status === 200 && document.body.subarray(0, 5).toString() !== '%PDF-';
    retry++
  ) {
    const status = tools.cheerio.load(document.text())
    if (!status('#UpdateTimer').length || status('#form1').attr('action') !== './' + pdf[1]) break
    const state = status('#__VIEWSTATE').val()
    if (!state) throw Error('Missing Clerk image refresh state')
    await new Promise((resolve) => setTimeout(resolve, 3000))
    document = await tools.http.request({
      method: 'POST',
      url: clerk + pdf[1],
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body:
        '__EVENTTARGET=UpdateTimer&__EVENTARGUMENT=&__VIEWSTATE=' +
        encodeURIComponent(state) +
        '&__VIEWSTATEGENERATOR=' +
        encodeURIComponent(status('#__VIEWSTATEGENERATOR').val()),
    })
  }
  if (
    document.status !== 302 ||
    !document.headers.location ||
    new URL(document.headers.location, clerk).href !== clerk + 'load_Redact.aspx'
  )
    throw Error('No public redacted PDF redirect from the Volusia Clerk')
  document = await tools.http.get(clerk + 'load_Redact.aspx')
  if (document.status !== 200 || document.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Expected recorded Volusia mortgage PDF, HTTP ' + document.status)
  await tools.capture.save('mortgage', res)
  await tools.capture.save('document', document)
}
