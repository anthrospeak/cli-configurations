const host = 'https://cc.co.bastrop.tx.us'
const entry = host + '/RealEstate/SearchEntry.aspx'
const result = host + '/RealEstate/SearchResults.aspx'
const viewer = host + '/Controls/LTViewer.aspx'
function dateOk(s) {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function consent(params) {
  // https://cc.co.bastrop.tx.us/
  if (
    Object.keys(params || {}).join() !== 'disclaimerAccepted' ||
    params.disclaimerAccepted !== true
  )
    throw Error(
      'Read and accept the Bastrop Clerk public records disclaimer before individual use',
    )
}
async function get(tools, url, body, redirect, initial = true) {
  const response = await tools.http.request({
    url,
    method: body ? 'POST' : 'GET',
    ...(body
      ? { body, headers: { 'content-type': 'application/x-www-form-urlencoded', Referer: url } }
      : {}),
  })
  if (
    initial &&
    !body &&
    url === entry &&
    response.status === 302 &&
    [entry, entry.slice(host.length)].includes(response.headers.location.split('?')[0])
  )
    return get(tools, host + response.headers.location.replace(host, ''), null, null, false)
  if (redirect) {
    const target = response.headers.location
    if (
      response.status !== 302 ||
      ![
        redirect,
        redirect.slice(host.length),
        redirect.split('/').pop(),
        './' + redirect.split('/').pop(),
      ].includes(target)
    )
      throw Error(
        'Unexpected Clerk redirect ' +
          response.status +
          ' to ' +
          String(target || '')
            .split('?')[0]
            .slice(-25),
      )
    return get(tools, redirect)
  }
  if (body && url === host + '/' && response.status === 302 && ['/',host + '/'].includes(response.headers.location))
    return get(tools, host + '/')
  if (response.status !== 200)
    throw Error(
      'Clerk service HTTP ' +
        response.status +
        ' ' +
        url.split('?')[0] +
        ' to ' +
        String(response.headers.location).split('?')[0].slice(-40),
    )
  return response
}
const enc = (s) => encodeURIComponent(s).replace(/%20/g, '+')
const clean = (s) =>
  String(s || '')
    .replace(/\s+/g, ' ')
    .trim()
async function search(tools, date) {
  // Acknowledge the public notice in this anonymous session only.
  const home = tools.cheerio.load((await get(tools, host + '/')).text())
  const notice = clean(home('body').text())
  if (!notice.includes('indemnify and hold harmless') || !notice.includes('Bastrop County') ||
      !home('a[href*="lnkAccept"]').length) throw Error('Review the Bastrop Clerk disclaimer')
  const fields = { __EVENTTARGET: 'ctl00$cph1$lnkAccept', __EVENTARGUMENT: '' }
  home('input[type=hidden][name]').each((i, field) => {
    const name = home(field).attr('name')
    if (name.startsWith('__') && !Object.hasOwn(fields, name)) fields[name] = home(field).attr('value') || ''
  })
  const post = Object.entries(fields).map(([k,v]) => enc(k) + '=' + enc(v)).join('&')
  const acknowledged = await get(tools, host + '/', post)
  if (!acknowledged.text().includes('/RealEstate/SearchEntry.aspx')) throw Error('Clerk entry unavailable')
  const $ = tools.cheerio.load((await get(tools, entry)).text())
  const labels = $('label[for]').toArray().filter(l => clean($(l).text()) === 'DEED OF TRUST')
  if (labels.length !== 1) throw Error('Missing trust deed option')
  const checkbox = $('#' + $(labels[0]).attr('for'))
  if (
    checkbox.length !== 1 ||
    $('label[for="' + checkbox.attr('id') + '"]')
      .text()
      .trim() !== 'DEED OF TRUST'
  )
    throw Error('Missing mortgage type')
  const form = {}
  $('input[name]').each((i, el) => {
    const name = $(el).attr('name')
    if (
      !/login/i.test(name) &&
      (['text', 'hidden'].includes($(el).attr('type')) ||
        $(el).attr('checked') !== undefined ||
        el === checkbox[0])
    )
      form[name] = $(el).attr('value') || ''
  })
  $('select[name]').each((i, el) => {
    form[$(el).attr('name')] = $(el).val() || ''
  })
  const stamp = '01' + date.split('-').map(Number).join('-') + '-0-0-0-0'
  for (const key in form) {
    if (key.startsWith('cphNoMargin_f_') && key.endsWith('_clientState')) {
      const value = /ddcDateFiled(From|To)_clientState$/.test(key) ? stamp : '01'
      form[key] = '|0|' + value + '||[[[],[],[]],[[],[]],"' + value + '"]'
    }
  }
  form.__EVENTTARGET = $('#cphNoMargin_SearchButtons1_btnSearch').attr('name')
  form.__EVENTARGUMENT = '0'
  const body = Object.entries(form)
    .map(([k, v]) => enc(k) + '=' + enc(v))
    .join('&')
  const page = await get(tools, entry, body, result)
  const doc = tools.cheerio.load(page.text())
  const totals = doc('[id$="_TotalRows"]')
    .toArray()
    .map((el) => clean(doc(el).text()))
    .filter(Boolean)
  const day = date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4)
  const criteria = clean(doc('body').text())
  if (
    !criteria.includes('Filed Date between ' + day + ' and ' + day) ||
    !criteria.includes('Document Type is DEED OF TRUST')
  )
    throw Error('Clerk did not confirm the requested filing date and type')
  if (criteria.includes('No records found') && !totals.some(v => +v > 0)) return []
  const rows = []
  for (const el of doc('a[href*="global_id="][href*="type=dtl"]').toArray()) {
    const cells = doc(el).closest('tr').children('td')
    const value = (i) => clean(cells.eq(i).text())
    const values = cells.toArray().map((_, i) => value(i))
    const keys = values.filter(v => /^OPR\d+$/.test(v))
    const row = {
      instrumentNumber: value(3),
      recordDate: date,
      globalId: keys[0],
    }
    if (
      doc(el).attr('href') !== './SearchResults.aspx?global_id=' + row.globalId + '&type=dtl' ||
      value(8) !== day || keys.length !== 1 ||
      values.filter(v => v === 'DEED OF TRUST').length !== 2 ||
      !/^OPR\d+$/.test(row.globalId) ||
      !/^\d+$/.test(row.instrumentNumber) || value(1) !== 'View'
    )
      throw Error('Inconsistent Clerk result')
    rows.push(row)
  }
  if (
    !totals.length ||
    totals.some((v) => !/^\d+$/.test(v) || +v !== rows.length) ||
    rows.length > 20 ||
    new Set(rows.map((r) => r.globalId)).size !== rows.length ||
    new Set(rows.map((r) => r.instrumentNumber)).size !== rows.length
  )
    throw Error('Incomplete Clerk result: ' + rows.length + ' rows, totals ' + totals.join('/'))
  return rows
}
export async function list({ from, to, params, tools }) {
  consent(params)
  if (typeof from !== 'string' || typeof to !== 'string' || !dateOk(from) || !dateOk(to) || from > to) throw Error('Invalid dates')
  const rows = []
  for (let d = from; d <= to; d = new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10))
    rows.push(...(await search(tools, d)))
  return { rows, portalTotal: rows.length, truncated: false }
}
export async function fetch({ input, params, tools }) {
  consent(params)
  const r = input
  if (
    !r ||
    Object.keys(r).sort().join() !== 'globalId,instrumentNumber,recordDate' ||
    typeof r.recordDate !== 'string' || !dateOk(r.recordDate) ||
    typeof r.globalId !== 'string' ||
    !/^OPR\d+$/.test(r.globalId) ||
    typeof r.instrumentNumber !== 'string' || !/^\d{1,15}$/.test(r.instrumentNumber)
  )
    throw Error('Use unchanged Clerk mortgage row')
  // The anonymous viewer redirects to the landing page without the search context.
  // Reopen the same recording day, check every field and use only this instrument.
  const rows = await search(tools, r.recordDate)
  const found = rows.filter((t) => t.globalId === r.globalId)
  if (found.length !== 1 || Object.keys(r).some((k) => found[0][k] !== r[k]))
    throw Error('Listed mortgage mismatch')
  const screen = await get(
    tools,
    result + '?global_id=' + r.globalId + '&type=img',
    null,
    host + '/RealEstate/SearchImage.aspx',
  )
  if (!screen.text().includes('/Controls/LTViewer.aspx')) throw Error('Missing Clerk image viewer')
  const $ = tools.cheerio.load((await get(tools, viewer)).text())
  const count = $('#pageList input[type=checkbox]').length
  if (
    !count ||
    count > 1000 ||
    clean($('#lblInstNum').text()) !== r.instrumentNumber ||
    $('option[selected][value="' + r.globalId + '"]').length !== 1 ||
    clean($('#lblChargedPrint').text()) !== 'Free Clean copy' ||
    $('#rdoPnt[value=P]:not([disabled])').length !== 1
  )
    throw Error('No verified free copy for this mortgage')
  if ($('#chkCertCopy:checked').length) throw Error('Certified copy selected')
  const options =
    '?t=P&id=' +
    r.globalId +
    '&pgs=' +
    (count === 1 ? '1' : '1%20-%20' + Math.min(4, count)) +
    '&rnd=' +
    Math.random()
  const response = await get(tools, viewer, 'requestType=P&selectedItems=' + enc(options))
  const path = /^OK:(\/Controls\/PrintHelper\.aspx\?t=ond&id=\d+)$/.exec(
    response.text().trim(),
  )?.[1]
  if (!path) throw Error('No Clerk print response')
  await get(tools, host + path)
  const pdf = await get(tools, host + '/Controls/printHelper.aspx?r=' + Math.random())
  if (pdf.type !== 'application/pdf' || pdf.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Missing original recorded mortgage PDF')
  // The printable response is the evidence. Form state and the temporary print job stay in memory.
  await tools.capture.save(
    ['mortgage', r.instrumentNumber, r.recordDate, count].join('-'),
    pdf,
  )
}
