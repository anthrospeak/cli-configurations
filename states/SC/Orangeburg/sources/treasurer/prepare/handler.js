// Exact Treasurer map number. Neither a shortened APN nor a PIN is an exact search.
const validId = (id) => typeof id === 'string' && /^(?!0000)\d{14}$/.test(id)
const base = 'https://orangeburgtreasurer.qpaybill.com/Taxes/'
export async function fetch({ input, params, tools }) {
  const id = input?.request_identifier
  if (!validId(id) || Object.keys(input).length !== 1 || Object.keys(params || {}).length)
    throw Error('Expected one Orangeburg map number as text')
  const map = id
  const url = base + 'TaxesDefaultType4.aspx'
  const page = await tools.http.get(url)
  if (page.status !== 200) throw Error('Tax search unavailable')
  const form = tools.cheerio.load(page.text())
  if (
    !form('option[value="Map"]').length ||
    !form('#ctl00_MainContent_ddlYearList option[value="All"]').length
  )
    throw Error('Map search unavailable')
  const fields = {}
  for (const key of ['__VIEWSTATE', '__VIEWSTATEGENERATOR', '__EVENTVALIDATION']) {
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
  if ($('th').filter((_, th) => $(th).text().trim() === 'Identification No.').length !== 1)
    throw Error('Missing map search results')
  const bills = new Map(),
    years = new Set()
  $('tr').each((_, tr) => {
    const cells = $(tr).children('td')
    if (!$(tr).hasClass('gvrow') && !cells.find('a[href*="TaxesDetails"]').length) return
    if (cells.length !== 11 || cells.eq(5).text().trim() !== 'RealEstate')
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
      !/^20\d{2}$/.test(year) ||
      !form('#ctl00_MainContent_ddlYearList option[value="' + year + '"]').length ||
      bills.has(link[1]) ||
      years.has(year)
    )
      throw Error('Receipt search mismatch')
    years.add(year)
    bills.set(link[1], {
      recID: link[2],
      year,
      site: cells.eq(1).find('br').length ? cells.eq(1).contents().last().text().trim() : '',
    })
  })
  if (
    !bills.size ||
    new Set([...bills.values()].map((x) => x.recID)).size !== bills.size ||
    bills.size !== $('a[href*="TaxesDetails"]').length
  )
    throw Error('Incomplete Orangeburg real estate bills')
  // Only the public GET receipts constitute record evidence. Never save the search form or POST.
  for (const [receipt, { recID, year, site }] of bills) {
    const r = await tools.http.request({
      url: base + 'TaxesDetailsType4.aspx',
      method: 'GET',
      multiValueQueryString: { receiptNo: [receipt], recID: [recID] },
    })
    const page = tools.cheerio.load(r.text())
    const read = (k) => {
      const node = page('[id="ctl00_MainContent_lbl' + k + '"]')
      if (node.length > 1) throw Error('Duplicate receipt field')
      return node.text().trim()
    }
    if (
      r.status !== 200 ||
      read('RecordType') !== 'Real Estate' ||
      read('MapNo') !== map ||
      read('ReceiptNo') !== receipt ||
      read('TaxYr') !== year ||
      (site && read('PropAddress') !== site)
    )
      throw Error('Bill identity or address mismatch')
    await tools.capture.save('bill-' + bills.size + '-' + receipt, r)
  }
}
