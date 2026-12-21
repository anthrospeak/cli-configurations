// Billing accepts the public parcel number directly.
const headers = { 'X-Tenant': 'orange' }
const billing = 'https://bcpwa.ncptscloud.com/api/'

async function acquireParcel({ input, tools, params }) {
  if (Object.keys(params || {}).length) throw Error('Unexpected parameters')
  const id = input?.parcel_id
  if (Object.keys(input || {}).length !== 1 || typeof id !== 'string' || !/^(?!0{10})\d{10}$/.test(id))
    throw Error('Expected only parcel_id (Orange parcel number string)')
  const bills = []
  for (let pageIndex = 0; ; pageIndex++) {
    const search = await tools.http.request({
      url: billing + 'AdvancedBillSearch',
      method: 'POST',
      headers,
      json: { parcelId: id, pageIndex, pageSize: 100 },
    })
    if (search.status !== 200) throw Error('Bill search HTTP ' + search.status)
    const { results, totalCount } = search.json()
    if (!results?.length || !Number.isInteger(totalCount) || results.some((b) => b.parcelId !== id)) throw Error('Missing bill history')
    await tools.capture.save('bills-' + pageIndex, search)
    bills.push(...results)
    if (bills.length === totalCount) break
    if (bills.length > totalCount || pageIndex >= 20) throw Error('Inconsistent bill pagination')
  }
  const rows = bills.filter((b) => b.parcelId === id && b.billParentType === 'Real Property')
  if (!rows.length || new Set(rows.map((b) => b.id)).size !== rows.length)
    throw Error('Missing or duplicate real property bills')
  for (const row of rows) {
    if (typeof row.id !== 'string' || !/^\d+$/.test(row.id)) throw Error('Invalid bill ID')
    const result = await tools.http.request({
      url: billing + 'GetbillDetails?BillId=' + row.id,
      method: 'GET',
      headers,
    })
    if (result.status !== 200) throw Error('Bill detail HTTP ' + result.status)
    const b = result.json()
    if (
      b.id !== row.id ||
      b.parcelId !== id ||
      (b.searchParcelId && b.searchParcelId.padStart(10, "0") !== id) ||
      b.owners?.some((o) => o.isConfidential) ||
      b.taxYear !== row.taxYear ||
      b.formattedBillNumber !== row.billNumber
    )
      throw Error('Bill identity mismatch')
    await tools.capture.save('bill-' + row.id, result)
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
