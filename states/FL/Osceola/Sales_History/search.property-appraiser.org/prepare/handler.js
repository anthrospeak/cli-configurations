function parcelId(row) {
  if (Object.keys(row).length !== 1 ||
      (row.parcel && (Object.keys(row.parcel).length !== 1 || !row.parcel.parcel_identifier))) {
    throw Error('Expected a single direct parcel selector')
  }
  const raw = row.parcel_id ?? row.parcel?.parcel_identifier ?? row.request_identifier
  if (typeof raw !== 'string' || !/^\d{6}[A-Z0-9]{12}$|^\d{2}-\d{2}-\d{2}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(raw.trim())) {
    throw Error('Invalid Osceola parcel ID')
  }
  const id = raw.trim().toUpperCase().replace(/-/g, '')
  if (/^0+$/.test(id)) throw Error('Missing Osceola parcel ID')
  return id
}

async function sales(tools, id) {
  const filter = "strap eq '" + id + "'"
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://search.property-appraiser.org/api/v1/sales',
    multiValueQueryString: { $filter: [filter] },
  })
  if (response.status !== 200) throw Error('Sales HTTP ' + response.status)
  const result = response.json()
  if (result['@odata.nextLink']) throw Error('Incomplete sales history')
  if (!Array.isArray(result.value) || result.value.some(r => r.strap.trim() !== id || !r.dos)) {
    throw Error('Invalid sale date or inconsistent parcel IDs')
  }
  return { response, rows: result.value }
}

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const history = await sales(tools, id)
  if (!history.rows.length) throw Error('No sales for this parcel')
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://search.property-appraiser.org/api/v1/ParcelMarket',
    multiValueQueryString: { $filter: ["strap eq '" + id + "'"] },
  })
  if (response.status !== 200) throw Error('ParcelMarket HTTP ' + response.status)
  const parcel = response.json()
  if (parcel['@odata.nextLink'] || !Array.isArray(parcel.value)) throw Error('Incomplete parcel result')
  const rows = parcel.value
  if (rows?.length !== 1 || rows[0].strap.trim() !== id) throw Error('Expected one matching parcel')
  await tools.capture.save('history', history.response)
  await tools.capture.save('parcel', response)
}
