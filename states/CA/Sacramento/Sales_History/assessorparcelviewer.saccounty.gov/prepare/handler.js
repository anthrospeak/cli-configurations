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
  // A parcel can have a document that is not a transfer, such as a notice.
  if (!/^(?:GRANT DEED|QUIT ?CLAIM DEED|TRUSTEE'?S? DEED|GIFT DEED|TAX DEED)\b/i.test(parcel.DocumentTypeDescription) ||
      !/^\d{4}-\d{2}-\d{2}T/.test(parcel.DocumentDate)) {
    throw Error('No supported transfer deed on the current parcel record')
  }
  await tools.capture.save('parcel', response)
}
