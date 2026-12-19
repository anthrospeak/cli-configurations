const land = 'https://lrcpwa.ncptscloud.com/api/'
const headers = { 'X-Tenant': 'randolph' }

async function parcel(input, tools) {
  const id = input?.parcel_id
  if (Array.isArray(input) || Object.keys(input || {}).length !== 1 || typeof id !== 'string' || !/^\d{10}$/.test(id))
    throw Error('Expected Randolph PIN as a string')
  const result = await tools.http.request({
    url: land + 'SimpleParcelSearch?query=' + id + '&pageIndex=0&pageSize=50',
    method: 'GET',
    headers,
  })
  if (result.status !== 200) throw Error('Parcel search HTTP ' + result.status)
  const { results, totalCount } = result.json()
  const rows = results?.filter((r) => r.formattedPin?.replace(/-/g, '') === id)
  if (results?.length !== totalCount || rows?.length !== 1 || typeof rows[0].id !== 'string' || !/^\d+$/.test(rows[0].id))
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
    p.pin !== id || p.pinExt !== '000' || p.formattedPin !== row.formattedPin ||
    p.id !== row.id ||
    typeof p.reid !== 'string' ||
    !/^\d+$/.test(p.reid) ||
    p.reid !== row.reid ||
    p.parcelId !== id || !/^[1-9]\d*[A-Z]?$/.test(p.physicalAddressStreetNumber) ||
    !p.propertyAddress1 ||
    p.propertyAddress1 !== row.propertyAddress1 ||
    p.propertyAddress2 !== row.propertyAddress2 ||
    p.physicalAddressState !== 'NC' ||
    row.isPending ||
    row.hasNonMappedParcels ||
    p.isPending ||
    p.nonMappedParcels?.length
  )
    throw Error('Parcel or situs mismatch')
  await tools.capture.save('search', result)
  await tools.capture.save('parcel', response)
  return p
}

export async function fetch({ input, tools, params }) {
  if (Object.keys(params || {}).length) throw Error('Unexpected parameters')
  await parcel(input, tools)
}
