// The statewide seed uses PIN + extension. NCPTS details take the internal id.
// The bill API takes the public REID, which can differ from that id.
const land = 'https://lrcpwa.ncptscloud.com/api/'
const headers = { 'X-Tenant': 'guilford' }

async function parcel(input, tools) {
  const id =
    input.parcel_id ??
    input.parcel?.parcel_identifier ??
    input.request_identifier ??
    input.source_identifier
  if (typeof id !== 'string' || !/^\d{10}-\d{3}$/.test(id))
    throw Error('Expected Guilford PIN-EXT as a string')
  const result = await tools.http.request({
    url: land + 'SimpleParcelSearch?query=' + id + '&pageIndex=0&pageSize=50',
    method: 'GET',
    headers,
  })
  if (result.status !== 200) throw Error('Parcel search HTTP ' + result.status)
  const { results, totalCount } = result.json()
  const rows = results?.filter((r) => r.formattedPin?.replace(/-/g, '') === id.slice(0, 10))
  if (results?.length !== totalCount || rows?.length !== 1 || !/^\d+$/.test(rows[0].id))
    throw Error('Ambiguous parcel search')
  const row = rows[0]
  const response = await tools.http.request({
    url: land + 'getParcelDetails?ParcelId=' + row.id,
    method: 'GET',
    headers,
  })
  if (response.status !== 200) throw Error('Land record HTTP ' + response.status)
  const p = response.json()
  if (
    p.pin + '-' + p.pinExt !== id ||
    p.id !== row.id ||
    typeof p.reid !== 'string' ||
    !/^\d+$/.test(p.reid) ||
    p.reid !== row.reid ||
    p.parcelId !== p.reid ||
    !p.propertyAddress1 ||
    p.propertyAddress1 !== row.propertyAddress1 ||
    p.propertyAddress2 !== row.propertyAddress2 ||
    p.physicalAddressState !== 'NC' ||
    p.isPending ||
    p.nonMappedParcels?.length
  )
    throw Error('Parcel or situs mismatch')
  await tools.capture.save('search', result)
  await tools.capture.save('parcel', response)
  return p
}

const billing = 'https://bcpwa.ncptscloud.com/api/'

export async function fetch({ input, tools }) {
  const p = await parcel(input, tools)
  const bills = []
  for (let pageIndex = 0; ; pageIndex++) {
    const search = await tools.http.request({
      url: billing + 'AdvancedBillSearch',
      method: 'POST',
      headers,
      json: { parcelId: p.reid, pageIndex, pageSize: 100 },
    })
    if (search.status !== 200) throw Error('Bill search HTTP ' + search.status)
    const { results, totalCount } = search.json()
    if (!results?.length || !Number.isInteger(totalCount)) throw Error('Missing bill history')
    await tools.capture.save('bills-' + pageIndex, search)
    bills.push(...results)
    if (bills.length === totalCount) break
    if (bills.length > totalCount || pageIndex >= 20) throw Error('Inconsistent bill pagination')
  }
  const rows = bills.filter((b) => b.parcelId === p.reid && b.billParentType === 'Real Property')
  if (!rows.length || new Set(rows.map((b) => b.id)).size !== rows.length)
    throw Error('Missing or duplicate real property bills')
  for (const row of rows) {
    if (!/^\d+$/.test(row.id)) throw Error('Invalid bill ID')
    const result = await tools.http.request({
      url: billing + 'GetbillDetails?BillId=' + row.id,
      method: 'GET',
      headers,
    })
    if (result.status !== 200) throw Error('Bill detail HTTP ' + result.status)
    const b = result.json()
    if (
      b.id !== row.id ||
      b.parcelId !== p.reid ||
      b.taxYear !== row.taxYear ||
      b.formattedBillNumber !== row.billNumber
    )
      throw Error('Bill identity mismatch')
    await tools.capture.save('bill-' + row.id, result)
  }
}
