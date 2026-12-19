const root = 'https://public.cdpehs.com/NCENVPBLo/'
const log = root + 'PDF_LOG/ShowPDF_LOGByPropAppTable.aspx'
const view = root + 'Non_ISD/PDFView.aspx'
function client(tools) {
  return async (url, query, body) => {
    const headers = {}
    const res = await tools.http.request({
      url,
      method: body ? 'POST' : 'GET',
      headers,
      multiValueQueryString: query,
      ...(body ? { body } : {}),
    })
    if (res.status !== 200) throw Error('Public forms HTTP ' + res.status)
    return res
  }
}
function post($, target, updates = {}) {
  const data = {}
  $('input[type=hidden],input[type=text],select').each((_, el) => {
    const name = $(el).attr('name')
    if (name) data[name] = $(el).val() || ''
  })
  Object.assign(data, updates, { __EVENTTARGET: target, __EVENTARGUMENT: '' })
  return Object.keys(data)
    .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(data[k]))
    .join('&')
}
const search = root + 'OSW_PROPERTY/ShowOSW_PROPERTYTablePage.aspx'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function validate(row) {
  if (
    Object.keys(row || {})
      .sort()
      .join() !== 'pin,request_identifier' ||
    ![row.pin, row.request_identifier].every(
      (x) => typeof x === 'string' && /^[1-9]\d{0,8}$/.test(x),
    )
  )
    throw Error('Expected unchanged Stanly file ID and PIN row')
  return row
}
function total($) {
  const m = /\bof\s+(\d+)\s+(\d+)\s+Items\s*\/\s*Page/i.exec(
    clean(
      $('body')
        .html()
        .replace(/<[^>]+>|&nbsp;/gi, ' '),
    ),
  )
  if (!m || +m[1] > 1) throw Error('Incomplete results or more than one page')
  return +m[2]
}
// The county date search covers applications. Restrict it to well files. Only
// the original issued Well Construction Permit can supply improvement facts.
export async function list({ from, to, params, tools, ...rest }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(rest).length ||
    typeof from !== 'string' ||
    from !== to ||
    !/^\d{4}-\d\d-\d\d$/.test(from) ||
    from <= '1900-01-01' ||
    new Date(from).toISOString().slice(0, 10) !== from
  )
    throw Error('Expected one application day')
  const date = from.replace(/^(\d{4})-(\d\d)-(\d\d)$/, '$2/$3/$1')
  const request = client(tools),
    query = { ESTTST_CTY: ['C84'] }
  const prefix = 'ctl00$PageContent$'
  const before = tools.cheerio.load((await request(search, query)).text())
  if (
    before('#ctl00_PageContent_COUNTY_IDFilter').val() !== '84' ||
    clean(before('#ctl00_PageContent_COUNTY_IDFilter option:selected').text()) !== 'Stanly' ||
    clean(before('#ctl00_PageContent_APPL_TYPE_IDFilter1 option[value="5"]').text()) !== 'WELL'
  )
    throw Error('Expected Stanly well search')
  const form = post(before, prefix + 'OSW_PROPERTYSearchButton$_Button', {
    [prefix + 'APPL_TYPE_IDFilter1']: '5',
    [prefix + 'APPL_DATEFromFilter1']: date,
    [prefix + 'APPL_DATEToFilter1']: date,
  })
  const $ = tools.cheerio.load((await request(search, query, form)).text())
  if (
    $('#ctl00_PageContent_COUNTY_IDFilter').val() !== '84' ||
    $('#ctl00_PageContent_APPL_TYPE_IDFilter1').val() !== '5' ||
    !['From', 'To'].every(
      (which) =>
        Date.parse($('#ctl00_PageContent_APPL_DATE' + which + 'Filter1').val()) ===
        Date.parse(date),
    )
  )
    throw Error('Search filters changed')
  const rows = []
  $('input[type=checkbox][id$="_OSW_PROPERTYRecordRowSelection"]').each((_, el) => {
    const cell = $(el).closest('td').next()
    const fields = cell.html().split(/<br\s*\/?>/i)
    const request_identifier = clean(cell.find('span').first().text())
    const pin = clean(fields[1])
    rows.push(validate({ request_identifier, pin }))
  })
  if (
    rows.length !== total($) ||
    new Set(rows.map((r) => r.request_identifier)).size !== rows.length
  )
    throw Error('Incomplete or duplicate property results')
  return rows
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('Unexpected params')
  const row = validate(input)
  const req = client(tools),
    query = { OSW_PROPERTY: [row.request_identifier], ESTTST_CTY: ['C84'] }
  const record = await req(log, query),
    $ = tools.cheerio.load(record.text())
  const all = $('a[title="View File"]')
  const forms = all.filter((_, a) => clean($(a).closest('td.ttc').next().text()) === 'Well Permit')
  if (
    !record.text().includes('OSW_PROPERTY=' + row.request_identifier + '&amp;ESTTST_CTY=C84"') ||
    clean($('td.dfv').first().text()) !== row.pin ||
    forms.length !== 1 ||
    total($) !== all.length
  )
    throw Error('Missing or ambiguous well permit or conflicting file')
  const target =
    /^javascript:__doPostBack\('(ctl00\$PageContent\$VW_PDFDOC_PUBLICTableControlRepeater\$ctl\d+\$ImageBttn1\$_Button)',''\)$/.exec(
      forms.attr('href'),
    )?.[1]
  if (!target) throw Error('Missing public document link')
  const reply = await req(log, query, post($, target))
  if (!reply.text().includes("window.open('../Non_ISD/PDFView.aspx'"))
    throw Error('No permit viewer')
  const pdf = await req(view, {})
  if (pdf.type !== 'application/pdf' || !pdf.body.toString().startsWith('%PDF-'))
    throw Error('No original permit PDF')
  await tools.capture.save('forms', record)
  await tools.capture.save('permit', pdf)
}
