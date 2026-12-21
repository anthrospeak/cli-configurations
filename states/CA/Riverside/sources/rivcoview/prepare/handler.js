function parcelId(row) {
  const raw = row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier
  if (typeof raw !== 'string') throw Error('Expected a string Riverside APN')
  const id = raw.trim()
  if (!/^\d{3}-?\d{3}-?\d{3}$/.test(id)) throw Error('Expected a nine-digit Riverside APN')
  return id.replace(/-/g, '')
}

export async function fetch({ params, input, tools }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected parameters')
  if (Object.keys(input).length !== 1) throw Error('Expected one Riverside parcel ID')
  const id = parcelId(input)
  const response = await tools.http.request({
    method: 'POST',
    url: 'https://rivcoview.rivcoacr.org/data/ajaxcalls/db/getData.php',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'qtype=assessment_info&field=mv_Location%3APIN&value=' + id,
  })
  if (response.status !== 200) throw Error('RivCoView HTTP ' + response.status)
  const rows = response.json()
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0].Account !== id)
    throw Error('Expected a single RivCoView assessment matching the requested APN')
  // The public JSON includes a Maps key and a Street View URL containing it.
  // Omit those two presentation fields before embedding the assessment.
  delete rows[0].key
  delete rows[0].strview
  const encoded = encodeCapture(JSON.stringify(rows))
  await tools.capture.save('assessment', { ...response, encoded })
}

// CLI 2.7 accepts base64 capture bytes but only decodes base64 in Buffer.
function encodeCapture(text) {
  const bytes = Buffer.from(text)
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let encoded = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const block = (bytes[i] << 16) | (bytes[i + 1] << 8) | (bytes[i + 2] | 0)
    encoded += alphabet[block >>> 18] + alphabet[(block >>> 12) & 63]
    encoded += i + 1 < bytes.length ? alphabet[(block >>> 6) & 63] : '='
    encoded += i + 2 < bytes.length ? alphabet[block & 63] : '='
  }
  return encoded
}
