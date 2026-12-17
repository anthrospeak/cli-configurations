function parcelId(row) {
  const id = row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier
  if (typeof id !== 'string' || !/^\d{14}$/.test(id)) throw Error('Expected a 14-digit Sacramento APN string')
  return id
}

export async function list({ params }) {
  const rows = params.rows ?? params.parcel_ids?.map(parcel_id => ({ parcel_id }))
  if (!Array.isArray(rows)) throw Error('Pass seed rows or parcel_ids in --params')
  return rows.map(row => ({ ...row, request_identifier: parcelId(row) }))
}

const parcels = 'https://assessorparcelviewer.saccounty.gov/GISWebService/api/gisapps/parcels/'

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const response = await tools.http.get(parcels + 'public/' + id)
  if (response.status !== 200) throw Error('Parcel HTTP ' + response.status)
  const parcel = response.json()
  if (parcel?.APN !== id) throw Error('Missing or mismatched Sacramento parcel')
  await tools.capture.save('parcel', response)
}
