const base = 'https://acclaim.highlandsclerkfl.gov/AcclaimWeb/'
async function request(tools, path, fields) {
  const response = await tools.http.request({
    url: base + path,
    ...(fields
      ? {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: Object.entries(fields)
            .map(([key, val]) => key + '=' + encodeURIComponent(val))
            .join('&'),
        }
      : { method: 'GET' }),
  })
  if (response.status !== 200) throw Error('Highlands clerk HTTP ' + response.status)
  return response
}
function validate(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'book_page,item,recorded,request_identifier' ||
    Object.values(row).some((x) => typeof x !== 'string') ||
    !/^\d+$/.test(row.request_identifier) ||
    !/^\d+$/.test(row.item) ||
    !/^\d+\/\d+$/.test(row.book_page) ||
    !/^\d{4}-\d\d-\d\d$/.test(row.recorded) ||
    new Date(row.recorded).toISOString().slice(0, 10) !== row.recorded
  )
    throw Error('Expected the original Highlands mortgage row')
}
export async function list({ from, to, tools, params }) {
  if (Object.keys(params || {}).length) throw Error('Dates only')
  const form = (await request(tools, 'Search/SearchTypeDocType')).text()
  if (
    !form.includes('"MORTGAGE (M)","Value":"167"') ||
    !/if \(false === true\)\s*\{\s*grecaptcha.execute\(\);/.test(form)
  )
    throw Error('Review current clerk search requirements')
  const rows = []
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += 86400000) {
    const day = new Date(ms).toISOString().slice(0, 10)
    const date = day.slice(5, 7) + '/' + day.slice(8) + '/' + day.slice(0, 4)
    const range = { BE: date, UI: date }
    const history = {
      DocTypesList: { BE: '167', UI: 'MORTGAGE (M)' },
      FromDatePicker: range,
      ToDatePicker: range,
    }
    const page = await request(tools, 'Search/SearchTypeDoctype', {
      HistoryObject: JSON.stringify(history),
      DocTypesList: '167',
      DocTypesGroupList: 'All|All',
      DateRange: 'SpecificDateRange',
      DateFrom: date,
      DateTo: date,
    })
    if (!page.text().includes('/AcclaimWeb/Search/GetSearchResults'))
      throw Error('Clerk search unavailable')
    const grid = (
      await request(tools, 'Search/GetSearchResults', {
        page: 1,
        pageSize: 500,
        sort: '',
        group: '',
        filter: '',
      })
    ).json()
    if (
      grid.Errors ||
      !Array.isArray(grid.Data) ||
      grid.Total !== grid.Data.length ||
      grid.Total >= 500
    )
      throw Error('Incomplete daily search')
    for (const entry of grid.Data) {
      if (
        entry.DocType !== 'M' ||
        entry.DocTypeDescription !== 'MORTGAGE' ||
        entry.BookType !== 'OR' ||
        entry.RecordDate !== day.replaceAll('-', '/') ||
        !Number.isSafeInteger(entry.TransactionItemId)
      )
        throw Error('Wrong mortgage record')
      const row = {
        request_identifier: entry.InstrumentNumber,
        item: String(entry.TransactionItemId),
        book_page: entry.BookPage,
        recorded: entry.RecordDate.replaceAll('/', '-'),
      }
      validate(row)
      rows.push(row)
    }
  }
  if (new Set(rows.map((x) => x.request_identifier)).size !== rows.length)
    throw Error('Duplicate instrument')
  return { rows, portal_total: rows.length }
}
export async function fetch({ input, tools, params }) {
  if (Object.keys(params || {}).length) throw Error('Unexpected parameters')
  validate(input)
  // The public viewer requires a short-lived reference. Keep it and the viewer state in memory.
  async function reference() {
    const t = (await request(tools, 'Document/GetToken?itemId=' + input.item)).json().token
    if (typeof t !== 'string' || !t) throw Error('No public viewer reference')
    return t
  }
  const page = await request(
    tools,
    'Document/DocDetails?incomingTransactionItemId=' + encodeURIComponent(await reference()),
  )
  const $ = tools.cheerio.load(page.text())
  $('script,style').remove()
  const text = $('body').text().replace(/\s+/g, ' ')
  const match = text.match(
    /Instr #\s*(\d+)\s*Record Date\s*(\d+)\/(\d+)\/(\d{4})[^]*?Book Type\s*OR - Official Records\s*Book\/Page\s*(\d+\/\d+)\s*Instr #\s*(\d+)\s*Number Of Pages\s*(\d+)\s*Doc Type\s*M - MORTGAGE\b/,
  )
  if (
    !match ||
    match[1] !== input.request_identifier ||
    match[6] !== match[1] ||
    match[5] !== input.book_page ||
    [match[4], match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-') !== input.recorded ||
    !page.text().includes("GetToken('" + input.item + "')")
  )
    throw Error('Mismatched clerk row')
  const viewer = (
    await request(tools, 'Image/DocumentPdfAllPages', {
      incomingTransactionItemId: await reference(),
      torrensType: '',
      typeEnum: 'OfficialRecord',
    })
  ).json()
  if (!viewer.success || Number(viewer.numberOfPagesInDocument) !== Number(match[7]))
    throw Error('Original scan unavailable')
  const scan = await tools.http.request({
    url: base + 'Image/PrintDocument',
    method: 'GET',
    multiValueQueryString: { transactionItemId: [input.item] },
  })
  if (scan.status !== 200 || scan.body.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Original PDF unavailable')
  await tools.capture.save('instrument', scan)
}
