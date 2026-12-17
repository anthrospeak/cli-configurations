// Pinellas STRAP order in the statewide cadastral file is range, township, section.
function parcelId(row) {
  const id = row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier
  if (typeof id !== 'string' || !/^(?:[A-Z0-9]{18}|\d{2} \d{2} \d{2} [A-Z0-9]{5} [A-Z0-9]{3} [A-Z0-9]{4})$/i.test(id.trim())) {
    throw Error('Expected a Pinellas STRAP or statewide parcel_id')
  }
  return id.trim().replace(/ /g, '').toUpperCase()
}

// This is a parcel lookup. Date ranges do not restrict historical rows.
export async function list({ params }) {
  const rows = params.rows ?? params.parcel_ids?.map(parcel_id => ({ parcel_id }))
  if (!Array.isArray(rows) || !rows.length) throw Error('Supply params.rows or params.parcel_ids')
  rows.forEach(parcelId)
  return rows
}

export async function fetch({ input, tools }) {
  const strap = parcelId(input)
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://www.pcpao.gov/property-details',
    multiValueQueryString: { s: [strap] },
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36' }
  })
  if (response.status !== 200) throw Error('Property Appraiser HTTP ' + response.status)
  const actual = response.text().match(/\bvar\s+g_strap\s*=\s*["']([A-Z0-9]{18})["']/i)?.[1]
  if (actual !== strap) throw Error('Mismatched or missing Pinellas parcel')
  await tools.capture.save('property-detail', response)
}
