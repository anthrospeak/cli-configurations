const base = 'https://spartanburgcountytax.qpaybill.com/Taxes/'
async function acquireParcel({ input, params, tools, ...extra }) {
  const id = input?.parcel_id
  if (
    Object.keys(extra).length ||
    typeof id !== 'string' ||
    !/^[1-9]-[0-9A-Z]{2}-[0-9A-Z]{2}-\d{3}\.\d{2}$/.test(id) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only a Spartanburg parcel_id')
  const map = id
  const url = base + 'TaxesDefaultType4.aspx'
  const form = tools.cheerio.load((await tools.http.get(url)).text())
  const fields = {}
  for (const key of [
    '__VIEWSTATE',
    '__VIEWSTATEGENERATOR',
    '__EVENTVALIDATION',
  ]) {
    fields[key] = form('#' + key).val()
    if (!fields[key]) throw Error('Tax search unavailable')
  }
  for (const [key, value] of Object.entries({
    SearchType: 'radAllSearchButton',
    PaidStatus: 'radAllPaymentsButton',
    ddlYearList: 'All',
    ddlCriteriaList: 'Map',
    txtCriteriaBox: map,
    btnSearch: 'Search',
  }))
    fields['ctl00$MainContent$' + key] = value
  const search = await tools.http.request({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: Object.entries(fields)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  })
  if (search.status !== 200 || search.text().includes('Page$'))
    throw Error('Incomplete receipt list')
  const $ = tools.cheerio.load(search.text())
  const bills = new Map()
  $('tr').each((_, tr) => {
    const cells = $(tr).children('td')
    if (
      !$(tr).hasClass('gvrow') &&
      !cells.find('a[href*="TaxesDetails"]').length
    )
      return
    if (cells.eq(5).text().trim() !== 'RealEstate')
      throw Error('Unexpected receipt type')
    const link = cells
      .find('a')
      .attr('href')
      ?.match(/^TaxesDetailsType4\.aspx\?receiptNo=(\d+)&recID=(\d+)$/)
    const year = cells.eq(2).text().trim()
    if (
      !link ||
      link[1] !== cells.eq(0).text().trim() ||
      cells.eq(4).text().trim() !== map ||
      !/^\d{4}$/.test(year) ||
      bills.has(link[1])
    )
      throw Error('Receipt search mismatch')
    bills.set(link[1], {
      recID: link[2],
      year,
      site: cells.eq(1).find('br').length
        ? cells.eq(1).contents().last().text().trim()
        : '',
    })
  })
  if (!bills.size || bills.size !== $('a[href*="TaxesDetails"]').length)
    throw Error('No Spartanburg real estate bills')
  // Only the public GET receipts constitute record evidence. Never save the search form or POST.
  for (const [receipt, { recID, year, site }] of bills) {
    const r = await tools.http.request({
      url: base + 'TaxesDetailsType4.aspx',
      method: 'GET',
      multiValueQueryString: { receiptNo: [receipt], recID: [recID] },
    })
    const page = tools.cheerio.load(r.text())
    const read = (k) =>
      page('#ctl00_MainContent_lbl' + k)
        .text()
        .trim()
    if (
      r.status !== 200 ||
      read('RecordType') !== 'Real Estate' ||
      read('MapNo') !== map ||
      read('ReceiptNo') !== receipt ||
      read('TaxYr') !== year ||
      (site && read('PropAddress') !== site) ||
      !read('Desc')
    )
      throw Error('Bill identity or address mismatch for ' + receipt)
    await tools.capture.save('bill-' + receipt, r)
  }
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
