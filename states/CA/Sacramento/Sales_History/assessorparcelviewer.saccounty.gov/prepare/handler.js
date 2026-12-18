function parcelId(row, params) {
  if (Object.keys(params ?? {}).length || Object.keys(row).length !== 1 ||
      (row.parcel && Object.keys(row.parcel).length !== 1)) throw Error('Supply only a Sacramento parcel selector')
  const id = row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier
  if (typeof id !== 'string' || !/^\d{14}$/.test(id) || /^0+$/.test(id)) throw Error('Expected a 14-digit Sacramento APN string')
  return id
}

function transferDate(parcel) {
  const description = String(parcel.DocumentTypeDescription ?? '').toUpperCase().trim()
  const types = description.split(/\s*\/\s*/)
  if (!types.every(type => /^(?:GRANT|CORP\.?|CORPORATION|JNT TEN|JOINT TENANCY|QUIT ?CLAIM|TRUSTEE'?S?|GIFT|TAX) DEED$/.test(type))) return null
  const date = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.exec(parcel.DocumentDate)?.[1]
  if (!date || !Number.isFinite(Date.parse(parcel.DocumentDate)) || new Date(date).toISOString().slice(0, 10) !== date ||
      (/^\d{8}$/.test(parcel.DocumentBook) && parcel.DocumentBook !== date.replace(/-/g, ''))) return null
  return date
}

const parcels = 'https://assessorparcelviewer.saccounty.gov/GISWebService/api/gisapps/parcels/'

export async function fetch({ input, params, tools }) {
  const id = parcelId(input, params)
  const response = await tools.http.get(parcels + 'public/' + id)
  if (response.status !== 200) throw Error('Parcel HTTP ' + response.status)
  const parcel = response.json()
  if (parcel?.APN !== id) throw Error('Missing or mismatched Sacramento parcel')
  if (!transferDate(parcel)) throw Error('No supported transfer deed on the current parcel record')
  await tools.capture.save('parcel', response)
}
