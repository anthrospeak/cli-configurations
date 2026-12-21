const root = 'https://bttaxpayerportal.com/ITSPublicMO/'
const valid = (id) => typeof id === 'string' && /^(?!0+$)\d{8}$/.test(id)
function selection(data, id) {
  if (data.numRecords !== 1 || data.rows?.length !== 1 || data.total !== 1)
    throw Error('Expected one Moore property')
  const { cell, id: key } = data.rows[0]
  const year = cell[6],
    pin = cell[5]
  const path = 'AppraisalCard.aspx?id=' + key
  if (
    cell[4] !== id ||
    !/^20\d\d$/.test(year) ||
    !/^\d{12}$/.test(pin) ||
    key !== id + '/' + year ||
    !cell[7].includes("href='" + root + path + "'") ||
    !cell[2]?.trim()
  )
    throw Error('Parcel or card mismatch')
  return { pin, year, key, street: cell[2] }
}
async function acquireParcel({ input, tools, params }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input || {}).join() !== 'parcel_id' ||
    !valid(input.parcel_id)
  )
    throw Error('Only a Moore parcel number is accepted')
  const id = input.parcel_id
  async function post(name, path, json) {
    const r = await tools.http.request({
      method: 'POST',
      url: root + path,
      headers: { 'content-type': 'application/json' },
      json,
    })
    if (r.status !== 200) throw Error('Appraisal HTTP ' + r.status)
    await tools.capture.save(name, r)
    return r
  }
  const search = await post('search', 'BasicSearch/GetSearchTablePartial/', {
    PageSize: 50,
    ParcelNumber: id,
    ParcelSearch: 'false',
  })
  if (!search.text().includes('id="BasicSearch"')) throw Error('Missing search table')
  const table = await post('table', 'BasicSearch/GetSearchTableData', {
    Page: 1,
    NumRows: 25,
    Table: 'BasicSearch',
  })
  const { year, key } = selection(table.json(), id)
  const detail = await post('detail', 'BasicSearch/ViewParcel', { parcelNumber: id, taxYear: year })
  const ref = /PopulateTable\("SalesData", '(\{~id~:~\d+~\})'\)/.exec(detail.text())?.[1]
  if (!ref || !detail.text().includes(id)) throw Error('Missing appraisal details')
  const sales = await post('history', 'Base/StaticTableData/', {
    Page: 1,
    Table: 'SalesData',
    PostData: ref.replace(/~/g, '"'),
  })
  if (sales.json().numRecords !== sales.json().rows?.length) throw Error('Truncated sales history')
  const card = await tools.http.request({
    method: 'GET',
    url: root + 'AppraisalCard.aspx',
    multiValueQueryString: { id: [key] },
  })
  if (card.status !== 200 || String.fromCharCode(...card.body.slice(0, 5)) !== '%PDF-')
    throw Error('Missing appraisal PDF')
  await tools.capture.save('card', card)
  // Follow only the same parcel's View Tax Bill Information link.
  if (!detail.text().includes(root + 'TaxBillSearch/Parcel?id=' + id + "'"))
    throw Error('Missing parcel bill link')
  const billSearch = await post('billsearch', 'TaxBillSearch/GetSearchTablePartial/', {
    PageSize: 50,
    ParcelNumber: id,
    ParcelSearch: 'true',
  })
  if (!billSearch.text().includes('PayTaxBills')) throw Error('Missing bill table')
  const bills = (
    await post('bills', 'TaxBillSearch/GetSearchTableData', {
      Page: 1,
      NumRows: 25,
      Table: 'PayTaxBills',
    })
  ).json()
  if (!Array.isArray(bills.rows) || bills.rows.length !== bills.numRecords || bills.total > 1)
    throw Error('Incomplete bill results')
  for (const [i, row] of bills.rows.entries()) {
    const [taxYear, billNumber] = row.cell
    if (
      !/^20\d\d$/.test(taxYear) ||
      !/^\d+$/.test(billNumber) ||
      row.id !== taxYear + '/' + billNumber ||
      row.cell[4].split('<br/>')[0] !== id
    )
      throw Error('Unexpected tax bill')
    const bill = await post('bill' + i, 'TaxBillSearch/ViewTaxBill', { taxYear, billNumber })
    const data = /PopulateTable\("TaxDistrictsData", '(\{~id~:~\d+~,~billedbycounty~:~true~\})'\)/.exec(
      bill.text(),
    )?.[1]
    if (!data || !bill.text().includes(id)) throw Error('Missing tax district detail')
    await post('levy' + i, 'Base/StaticTableData/', {
      Page: 1,
      Table: 'TaxDistrictsData',
      PostData: data.replace(/~/g, '"'),
    })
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
