function apnOf(input) {
  const id = input.parcel_id ?? input.request_identifier
  if (
    Object.keys(input).length !== 1 ||
    typeof id !== 'string' ||
    !/^(?:\d{10}|\d{3}-\d{3}-\d{2}-\d{2})$/.test(id) ||
    /^0[-0]+$/.test(id)
  )
    throw Error('Expected only a ten-digit San Diego APN')
  return id.replace(/-/g, '')
}

export async function fetch({ input, tools }) {
  const apn = apnOf(input)
  const response = await tools.http.get(
    'https://www.sdarcc.gov/bin/cosd/parcel-request?parcelNumber=' + apn,
  )
  if (response.status !== 200) throw Error('ARCC HTTP ' + response.status)
  const rows = response.json()
  if (rows.length !== 1 || rows[0].Parcel_number !== apn)
    throw Error('Expected one matching secured assessment')
  await tools.capture.save('assessment', response)
}
