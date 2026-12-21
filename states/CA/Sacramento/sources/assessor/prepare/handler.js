function parcelId(row, params) {
  if (Object.keys(params ?? {}).length || Object.keys(row).length !== 1 ||
      (row.parcel && Object.keys(row.parcel).length !== 1)) throw Error('Supply only a Sacramento parcel selector')
  const id = row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier
  if (typeof id !== 'string' || !/^\d{14}$/.test(id) || /^0+$/.test(id)) throw Error('Expected a 14-digit Sacramento APN string')
  return id
}

const parcels = 'https://assessorparcelviewer.saccounty.gov/GISWebService/api/gisapps/parcels/'

export async function fetch({ input, params, tools }) {
  const id = parcelId(input, params)
  const response = await tools.http.get(parcels + 'public/' + id)
  if (response.status !== 200) throw Error('Parcel HTTP ' + response.status)
  const parcel = response.json()
  if (parcel?.APN !== id) throw Error('Missing or mismatched Sacramento parcel')
  const roll = await tools.http.get(parcels + id + '/assessmentvaluescurrentyear')
  if (roll.status !== 200) throw Error('Assessment HTTP ' + roll.status)
  // Capture both responses once. Assessment eligibility belongs to Tax alone.
  roll.json()
  await tools.capture.save('parcel', response)
  await tools.capture.save('assessment', roll)
}
