const endpoint = 'https://property.spatialest.com/nc/durham-tax/data/getData.php'
const searchBody = id => 'qtype=search_results_byparcel&search_num=' + id
const detailBody = row => 'qtype=view_tax_bill&bill=' + row.Bill + '&taxyear=' + row.TaxYear + '&receipt=' + row.Receipt
function bills(data, id) {
  const rows = data.results
  if (!Array.isArray(rows) || !rows.length || new Set(rows.map(r => r.TaxYear)).size !== rows.length)
    throw Error('Missing or duplicate tax years')
  for (const [i, r] of rows.entries()) {
    if (r.PARID !== id || r.Parcel !== id || r.PersonalProperty || r.YearFor !== r.TaxYear ||
        !/^(19|20)\d\d$/.test(r.TaxYear) || r['Bill#'] !== id.padStart(10, '0') ||
        r.Bill !== [r['Bill#'],r.TaxYear,r.YearFor,'0000','00'].join('-') ||
        r.hasBill !== '1' || !/^\d+$/.test(r.Receipt) || r.rownum !== i + 1 ||
        !r.AssetDescription || r.AssetDescription !== rows[0].AssetDescription)
      throw Error('Unverified real property bill, supplemental levy or conflicting situs')
  }
  return rows
}
function bill(data, r) {
  const b = data.transactions?.[0]
  if (data.transactions?.length !== 1 || b.Parcel !== r.Parcel || b.Bill !== r['Bill#'] ||
      b.BILL_NUMBER !== r.Bill || b.TaxYear !== r.TaxYear || b.YearFor !== r.YearFor ||
      b.AssetDescription !== r.AssetDescription)
    throw Error('Bill detail conflicts with parcel or year')
  return b
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (Object.keys(params || {}).length || Object.keys(input || {}).join() !== 'parcel_id' ||
      typeof id !== 'string' || !/^[1-9]\d{0,9}$/.test(id)) throw Error('Expected only a Durham REID string')
  async function post(body) {
    const response = await tools.http.request({
      method: 'POST', url: endpoint, body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Requested-With': 'XMLHttpRequest' },
    })
    if (response.status !== 200) throw Error('Tax service HTTP ' + response.status)
    return response
  }
  const search = await post(searchBody(id))
  const rows = bills(search.json(), id)
  await tools.capture.save('search', search)
  for (const r of rows) {
    const detail = await post(detailBody(r))
    bill(detail.json(), r)
    await tools.capture.save('bill-' + r.TaxYear, detail)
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
