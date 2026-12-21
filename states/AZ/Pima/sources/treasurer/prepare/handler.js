// This layer is keyed by the assessor parcel, with no transaction-date index.
function parcelId(row) {
  const value = row.parcel_id ?? row.request_identifier
  if (
    Object.keys(row).length !== 1 ||
    typeof value !== 'string' ||
    !/^\d{3}-?\d{2}-?\d{3}[A-Z0-9]$/i.test(value)
  )
    throw Error('Expected one direct Pima parcel identifier')
  return value.replace(/-/g, '').toUpperCase()
}

export async function fetch({ input, tools, params }) {
  if (Object.keys(params ?? {}).length) throw Error('Unexpected Pima fetch parameters')
  const id = parcelId(input)
  const response = await tools.http.request({
    method: 'GET',
    url: 'https://www.to.pima.gov/propertyInquiry/',
    multiValueQueryString: { stateCode: [id] },
  })
  if (response.status !== 200) throw Error('Treasurer HTTP ' + response.status)
  const $ = tools.cheerio.load(response.text())
  if ($('h4 b').first().text().trim() !== id || !$('.yearlyCollapse').length) {
    throw Error('No matching Pima tax history')
  }
  // Strip the unrelated form's anti-forgery field only. Keep the public
  // assessment and statement HTML byte-for-byte, without DOM reserialization.
  const html = response
    .text()
    .replace(/<input\b[^>]*\bname\s*=\s*['"]csrfmiddlewaretoken['"][^>]*>/gi, '')
  if (/csrfmiddlewaretoken/i.test(html)) throw Error('Unexpected anti-forgery markup')
  await tools.capture.save('inquiry', {
    ...response,
    encoded: base64(Buffer.from(html)),
  })
}

// The prepare runtime decodes base64 but does not expose Buffer's encoder.
function base64(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const value = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
    out +=
      alphabet[value >>> 18] +
      alphabet[(value >>> 12) & 63] +
      (i + 1 < bytes.length ? alphabet[(value >>> 6) & 63] : '=') +
      (i + 2 < bytes.length ? alphabet[value & 63] : '=')
  }
  return out
}
