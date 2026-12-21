const base = 'https://acclaim.srccol.com/AcclaimWeb/'
async function post(tools, path, fields) {
  const response = await tools.http.request({
    url: base + path,
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: Object.entries(fields)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  if (
    response.status !== 200 &&
    !(
      path === 'search/Disclaimer' &&
      response.status === 302 &&
      response.headers.location?.endsWith('/AcclaimWeb/search/SearchTypeName')
    )
  )
    throw Error('Acclaim HTTP ' + response.status)
  return response
}
async function consent(tools, params) {
  if (params?.acceptDisclaimer !== true || Object.keys(params).length !== 1)
    throw Error('Confirm the Acclaim public records disclaimer with acceptDisclaimer')
  const home = await tools.http.get(base)
  if (
    !home.text().includes('Santa Rosa County presents') ||
    !home.text().includes('I accept the conditions above.') ||
    !home.text().includes('/AcclaimWeb/search/Disclaimer')
  )
    throw Error('Review current Acclaim disclaimer')
  await post(tools, 'search/Disclaimer', { Disclaimer: 'true' })
}
function iso(value) {
  const [m, d, y] = value.split('/')
  return [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-')
}
function detail($) {
  $('script,style').remove()
  const t = $('body').text().replace(/\s+/g, ' ')
  const record = t.match(
    /Record Date:\s*(\d+\/\d+\/\d{4}) (?:\d+:\d+:\d+ [AP]M )?Book Type:\s*OR - Official Records\s+Book \/ Page:\s*(\d+\/\d+)\s+Instrument Number:\s*(\d+)\b/,
  )
  if (
    !record ||
    !/Doc Type:\s*MTG - MORTGAGE\s+Mortgagor:/.test(t) ||
    $('#hdnInstrumentNumber').val() !== record[3]
  )
    throw Error('Missing recorded mortgage details')
  return {
    request_identifier: $('#hdnTransactionItemId').val(),
    instrument: record[3],
    book_page: record[2],
    recorded: iso(record[1]),
  }
}
export async function list({ from, to, tools, params }) {
  await consent(tools, params)
  const page = await tools.http.get(base + 'search/SearchTypeDocType')
  if (/captcha/i.test(page.text()) || !page.text().includes('"MORTGAGE (MTG)","Value":"101"')) throw Error('Unknown mortgage type')
  const rows = []
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += 86400000) {
    const day = new Date(ms)
    const date = [day.getUTCMonth() + 1, day.getUTCDate(), day.getUTCFullYear()].join('/')
    const search = await post(tools, 'search/SearchTypeDocType?Length=6', {
      DocTypes: '101',
      DocTypesDisplay: '101',
      'DocTypesDisplay-input': 'MORTGAGE (MTG)',
      RecordDateFrom: date,
      RecordDateTo: date,
      DateRangeList: ' ',
    })
    const form = tools.cheerio.load(search.text())
    if (
      form('#RecordDateFrom').val() !== date ||
      form('#RecordDateTo').val() !== date ||
      form('#DocTypesDisplay-input').val() !== 'MORTGAGE (MTG)' ||
      form('#formErrors').text().trim()
    )
      throw Error('Acclaim did not confirm the search')
    const recorded = iso(form('#RecordDateFrom').val())
    const grid = await post(tools, 'Search/GridResults?Length=6', {
      page: 1,
      size: 500,
      orderBy: '',
      groupBy: '',
      filter: '',
    })
    const { data, total } = grid.json()
    if (!Array.isArray(data) || total !== data.length || total >= 500)
      throw Error('Incomplete daily mortgage search')
    // A confirmed empty day has a zero grid and no results heading.
    if (
      total &&
      !search
        .text()
        .includes('From Record Date: ' + date + ', To Record Date: ' + date + ', Doc Type: MTG')
    )
      throw Error('Wrong daily mortgage grid')
    for (const entry of data) {
      if (
        entry.DeletedAfterVerify === true ||
        !/^\/Date\(\d+\)\/$/.test(entry.RecordDate) ||
        new Date(Number(entry.RecordDate.slice(6,-2))).toISOString().slice(0,10) !== recorded ||
        entry.DocTypeDescription !== 'MORTGAGE' ||
        entry.BookType !== 'OR' ||
        !Number.isSafeInteger(entry.TransactionItemId) ||
        !/^\d{9}$/.test(entry.InstrumentNumber) ||
        !/^\d+\/\d+$/.test(entry.BookPage)
      )
        throw Error('Unexpected mortgage search result')
      rows.push({
        request_identifier: String(entry.TransactionItemId),
        instrument: entry.InstrumentNumber,
        book_page: entry.BookPage,
        recorded,
      })
    }
  }
  if (new Set(rows.map((row) => row.instrument)).size !== rows.length)
    throw Error('Duplicate instrument')
  return { rows, portal_total: rows.length }
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(input).sort().join() !== 'book_page,instrument,recorded,request_identifier' ||
    Object.values(input).some((x) => typeof x !== 'string') ||
    !/^\d+$/.test(input.request_identifier) ||
    !/^\d{9}$/.test(input.instrument) ||
    !/^\d+\/\d+$/.test(input.book_page) ||
    !/^\d{4}-\d\d-\d\d$/.test(input.recorded)
  )
    throw Error('Expected an unchanged Acclaim mortgage listing')
  await consent(tools, params)
  const id = input.request_identifier
  const page = await tools.http.get(base + 'Details/documentdetails/' + id + '/0/0/0')
  const row = detail(tools.cheerio.load(page.text()))
  if (Object.keys(input).some((k) => input[k] !== row[k]))
    throw Error('Mortgage not found or listing conflicts with recorded instrument')
  const document = await tools.http.get(base + 'Image/DocumentPdfAllPages/' + id)
  if (document.status !== 200 || document.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('No public recorded mortgage scan')
  await tools.capture.save('detail', page)
  await tools.capture.save('instrument', document)
}
