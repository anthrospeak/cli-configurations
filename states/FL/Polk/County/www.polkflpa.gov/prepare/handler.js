// Polk Property Appraiser. The same parcel report includes values, final taxes and sales.
function parcelId(row) {
  const id = row.parcel_id ?? row.parcel?.parcel_identifier ?? row.request_identifier
  if (typeof id !== 'string' || !/^\d{18}$/.test(id)) throw Error('Expected an 18-digit Polk parcel string')
  if (row.county && !/^Polk( County)?$/i.test(row.county)) throw Error('Wrong county')
  return id
}

export function list({ params }) {
  const rows = params?.rows ?? params?.parcel_ids?.map(parcel_id => ({ parcel_id }))
  if (!Array.isArray(rows) || !rows.length) throw Error('Supply params.rows or params.parcel_ids')
  return rows.map(row => ({ ...row, request_identifier: parcelId(row) }))
}

export async function fetch({ input, tools }) {
  const id = parcelId(input)
  const url = 'https://www.polkflpa.gov/CamaDisplay.aspx'
  const query = { OutputMode: ['Display'], SearchType: ['RealEstate'], ParcelID: [id] }
  const get = () => tools.http.request({ method: 'GET', url, multiValueQueryString: query })
  let response = await get()
  if (response.status === 302) {
    // First visit sets a session cookie and redirects to the same report.
    query.cookie_test = ['true']
    response = await get()
  }
  if (response.status !== 200) throw Error('Appraiser HTTP ' + response.status)
  const match = /Parcel Details:\s*([\d-]+)/i.exec(response.text())
  if (match?.[1].replace(/-/g, '') !== id) throw Error('Parcel report missing or mismatched')
  await tools.capture.save('report', response)
}
