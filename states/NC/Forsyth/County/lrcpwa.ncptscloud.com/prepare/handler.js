const land = 'https://lrcpwa.ncptscloud.com/api/'
const headers = { 'X-Tenant': 'forsyth' }

async function parcel(input, tools) {
  const id = input?.parcel_id
  if (Object.keys(input || {}).length !== 1 || typeof id !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{4}\.\d{3}$/.test(id))
    throw Error('Expected Forsyth parcel number as a string')
  const reid = id.replace(/[-.]/g, '')
  const result = await tools.http.request({
    url: land + 'SimpleParcelSearch?query=' + reid + '&pageIndex=0&pageSize=50',
    method: 'GET',
    headers,
  })
  if (result.status !== 200) throw Error('Parcel search HTTP ' + result.status)
  const { results, totalCount } = result.json()
  const rows = results?.filter((r) => r.formattedPin === id.slice(0, 12) && r.reid === reid)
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
    p.pin + p.pinExt !== reid || p.formattedPin !== row.formattedPin ||
    p.id !== row.id ||
    typeof p.reid !== 'string' ||
    !/^\d+$/.test(p.reid) ||
    p.reid !== row.reid ||
    p.parcelId !== id || p.reid !== reid || String(p.parcelPk) !== p.id ||
    !p.propertyAddress1 || !/^[1-9]\d*[A-Z]?$/.test(p.physicalAddressStreetNumber) ||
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
