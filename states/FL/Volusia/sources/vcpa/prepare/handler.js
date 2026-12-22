function identifier(input) {
  const keys = Object.keys(input)
  if (
    keys.length !== 1 ||
    !['parcel_id', 'parcel', 'request_identifier', 'altkey'].includes(keys[0])
  )
    throw Error('Supply only one Volusia parcel selector')
  if (keys[0] === 'parcel' && Object.keys(input.parcel || {}).join() !== 'parcel_identifier')
    throw Error('Supply only parcel.parcel_identifier')
  const raw = input.parcel?.parcel_identifier ?? input[keys[0]]
  if (typeof raw !== 'string') throw Error('Expected a string identifier')
  const id = raw.trim().toUpperCase()
  if (/^\d{7}$/.test(id) && ['altkey', 'request_identifier'].includes(keys[0])) return id
  if (
    keys[0] === 'altkey' ||
    !/^\d{4}(?:[A-Z0-9]{8}|-[A-Z0-9]{2}-[A-Z0-9]{2}-[A-Z0-9]{4})$/.test(id)
  )
    throw Error('Invalid Volusia parcel identifier')
  return id.replace(/-/g, '')
}

// Public CSV export from the classic real property search. A single exact
// selector avoids both the report pages and a separate alternate-key lookup.
export async function fetch({ input, tools }) {
  const id = identifier(input)
  const field = id.length === 7 ? 'altkey' : 'short_parcel_id'
  const response = await tools.http.request({
    method: 'POST',
    url: 'https://vcpa.vcgov.org/api/export/parcel',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/csv' },
    body: 'search_type=rpc&' + field + '=' + id,
  })
  if (response.status !== 200) throw Error('VCPA export HTTP ' + response.status)
  if (!response.text().startsWith('"PARID","TAXYR","ROLL","ALT_ID",'))
    throw Error('Unexpected VCPA export')
  await tools.capture.save('roll', response)
}
