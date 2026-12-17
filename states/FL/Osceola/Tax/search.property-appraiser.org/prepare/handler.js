function parcelId(row) {
  const raw = row.parcel_id ?? row.parcel?.parcel_identifier ?? row.request_identifier
  if (typeof raw !== 'string') throw Error('Osceola parcel ID must be text')
  const id = raw.trim().toUpperCase().replace(/-/g, '')
  if (!/^\d{6}[A-Z0-9]{12}$/.test(id)) throw Error('Invalid Osceola parcel ID')
  return id
}

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://search.property-appraiser.org/api/v1/ParcelMarket',
    multiValueQueryString: { $filter: ["strap eq '" + id + "'"] },
  })
  if (response.status !== 200) throw Error('ParcelMarket HTTP ' + response.status)
  const rows = response.json().value
  if (rows?.length !== 1 || rows[0].strap.trim() !== id) throw Error('Expected one matching parcel')
  await tools.capture.save('parcel', response)

  const details = await tools.http.request({
    method: 'GET',
    url: 'https://search.property-appraiser.org/api/v1/PropertyValues',
    multiValueQueryString: { $filter: ["strap eq '" + id + "'"] },
  })
  if (details.status !== 200) throw Error('PropertyValues HTTP ' + details.status)
  const result = details.json()
  if (result['@odata.nextLink']) throw Error('Incomplete PropertyValues history')
  if (!result.value?.length || result.value.some(r => r.strap.trim() !== id)) {
    throw Error('No matching PropertyValues history or inconsistent parcel IDs')
  }
  await tools.capture.save('history', details)
}
