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

export async function fetch({ input, tools }) {
  const { book, page } = input
  if (![book, page].every((s) => typeof s === 'string' && /^[1-9]\d{0,5}$/.test(s)))
    throw Error('Supply real estate book and first page')
  await parcel(input, tools)
  const response = await tools.http.get(
    'https://rdlxweb.guilfordcountync.gov/gis/gis_viewimage.php?bookcode=r&booknum=' +
      book +
      '&bookpage=' +
      page,
  )
  if (response.status !== 200 || !response.body.subarray(0, 512).toString().includes('%PDF-'))
    throw Error('Expected a recorded image, HTTP ' + response.status)
  await tools.capture.save('instrument', response)
}
