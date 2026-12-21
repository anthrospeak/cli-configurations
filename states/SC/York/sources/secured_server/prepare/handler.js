async function acquireParcel({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{10}$/.test(input.parcel_id) ||
    /^0+$/.test(input.parcel_id)
  )
    throw Error('Expected only a ten digit York parcel_id')
  const id = input.parcel_id
  const url = 'https://www.secured-server.biz/YorkCounty/HP/'
  async function post(name, body) {
    const response = await tools.http.request({
      method: 'POST',
      url,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        referer: url,
        origin: 'https://www.secured-server.biz',
      },
      body,
    })
    if (response.status !== 200) throw Error(name + ' HTTP ' + response.status)
    await tools.capture.save(name, response)
    return response
  }
  const receipts = new Set()
  let total = 0,
    seen = 0
  for (let page = 1; ; page++) {
    const search = (
      await post(
        'search' + page,
        'command=SEARCH_TAX_RECORDS&searchQuery=' +
          id +
          '&page=' +
          page +
          '&pageSize=20&sortColumn=taxYear&sortDirection=DESC&yearFilter=All&typeFilter=All&statusFilter=All',
      )
    ).json()
    if (
      !search.success ||
      search.currentPage !== page ||
      !search.records.length
    )
      throw Error('Unavailable York tax history')
    if (page === 1) total = search.totalRecords
    if (
      !Number.isSafeInteger(total) ||
      search.totalRecords !== total ||
      search.totalPages !== Math.ceil(total / 20)
    )
      throw Error('Inconsistent tax result count')
    seen += search.records.length
    for (const row of search.records) {
      if (row.recordType !== 'Property') continue
      if (
        !/^[\d-]+$/.test(row.receiptNumber) ||
        receipts.has(row.receiptNumber)
      )
        throw Error('Ambiguous receipt')
      receipts.add(row.receiptNumber)
      const detail = await post(
        'bill' + receipts.size,
        'command=VIEW_PAGE&receiptNumber=' + row.receiptNumber,
      )
      const $ = tools.cheerio.load(detail.text())
      if (
        $('#parcelNumber').text().trim().replace(/-/g, '') !== id ||
        $('#receiptNumber').text().trim() !== row.receiptNumber ||
        $('#taxYear').text().trim() !== row.taxYear ||
        $('#recordType').text().trim() !== 'Property'
      )
        throw Error('Receipt identifiers do not match')
    }
    if (page >= search.totalPages) break
  }
  if (seen !== total || !receipts.size) throw Error('No property taxes')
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
