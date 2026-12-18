// Pinellas STRAP order in the statewide cadastral file is range, township, section.
function parcelId(row) {
  const keys = Object.keys(row || {})
  if (keys.length !== 1 || !['parcel_id', 'request_identifier', 'parcel'].includes(keys[0]) ||
      (keys[0] === 'parcel' && Object.keys(row.parcel || {}).join() !== 'parcel_identifier')) {
    throw Error('Expected a single direct parcel selector')
  }
  const id = row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier
  if (typeof id !== 'string' || !/^(?:\d{6}[A-Z0-9]{12}|\d{2} \d{2} \d{2} [A-Z0-9]{5} [A-Z0-9]{3} [A-Z0-9]{4})$/i.test(id.trim())) {
    throw Error('Expected a Pinellas STRAP or statewide parcel_id')
  }
  return id.trim().replace(/ /g, '').toUpperCase()
}

export async function fetch({ input, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('Parcel lookup takes no parameters')
  const strap = parcelId(input)
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://www.pcpao.gov/property-details',
    multiValueQueryString: { s: [strap] },
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36' }
  })
  if (response.status !== 200) throw Error('Property Appraiser HTTP ' + response.status)
  const html = response.text()
  const ids = [...html.matchAll(/\bvar\s+g_strap\s*=\s*["']([A-Z0-9]{18})["']/g)]
  const local = strap.replace(/^(..)(..)(..)(.....)(...)(....)$/, '$3-$2-$1-$4-$5-$6')
  const $ = tools.cheerio.load(html)
  if (ids.length !== 1 || ids[0][1] !== strap || $('[id="pacel_no"]').length !== 1 ||
      $('#pacel_no').text().trim() !== local) throw Error('Mismatched or missing Pinellas parcel')
  await tools.capture.save('property-detail', response)
}
