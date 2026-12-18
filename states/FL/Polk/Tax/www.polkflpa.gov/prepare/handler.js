// Polk Property Appraiser. The same parcel report includes values, final taxes and sales.
function parcelId(row) {
  const id = row.parcel_id ?? row.request_identifier
  if (Object.keys(row).length !== 1 || typeof id !== 'string' || !/^\d{18}$/.test(id) || /^0+$/.test(id))
    throw Error('Expected only a direct 18-digit Polk parcel selector')
  return id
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
  const $ = tools.cheerio.load(response.text())
  // Screen, print and mobile headings can repeat the same parcel.
  const ids = $('h1').toArray().map(h => /Parcel Details:\s*([\d-]+)/i.exec($(h).text())?.[1].replace(/-/g, ''))
  if (new Set(ids).size !== 1 || !/^\d{18}$/.test(ids[0]) || /^0+$/.test(ids[0]))
    throw Error('Missing or conflicting parcel headings')
  if (ids[0] !== id) throw Error('Parcel report mismatch')
  await tools.capture.save('report', response)
}
