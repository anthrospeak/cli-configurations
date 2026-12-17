function parcelId(row) {
  const id = row.parcel_id ?? row.request_identifier ?? row.parcel?.parcel_identifier
  if (typeof id !== 'string' || !/^\d{9}(?:0000)?$/.test(id)) {
    throw Error('Expected a nine-digit San Bernardino parcel number, optionally followed by 0000')
  }
  return id.slice(0, 9)
}

export function list({ params }) {
  const rows = params.rows ?? params.parcel_ids?.map((parcel_id) => ({ parcel_id }))
  if (!Array.isArray(rows)) throw Error('Provide params.rows or params.parcel_ids')
  rows.forEach(parcelId)
  return rows
}

// govPIMS sends its anonymous profile (PID=5) with every public parcel report.
// The CLI's crypto module has no cipher API. Reproduce the portal's single
// AES-256 CBC block from its public config, without user credentials or cookies.
function publicProfile(pc) {
  if (typeof pc !== 'string' || !/^[\x20-\x7e]{32}$/.test(pc))
    throw Error('Unexpected govPIMS config')
  const key = Array.from(pc, (c) => c.charCodeAt(0))
  const iv = key.slice(0, 16)
  const twice = (n) => (n << 1) ^ (n & 128 ? 0x11b : 0)
  const rotate = (x) => ((x << 1) | (x >> 7)) & 255
  const sbox = [99]
  let x = 1,
    y = 1
  do {
    x ^= twice(x)
    y ^= (y << 1) & 255
    y ^= (y << 2) & 255
    y ^= (y << 4) & 255
    if (y & 128) y ^= 9
    const a = rotate(y),
      b = rotate(a),
      c = rotate(b)
    sbox[x] = 99 ^ y ^ a ^ b ^ c ^ rotate(c)
  } while (x !== 1)

  let rc = 1
  for (let i = 32; i < 240; i += 4) {
    let word = key.slice(i - 4, i)
    if (i % 16 === 0) word = word.map((v) => sbox[v])
    if (i % 32 === 0) {
      word.push(word.shift())
      word[0] ^= rc
      rc = twice(rc)
    }
    for (let j = 0; j < 4; j++) key.push(key[i + j - 32] ^ word[j])
  }
  // The IV is the first key block, cancelling the initial AddRoundKey.
  let state = Array.from('PID=5', (c) => c.charCodeAt(0)).concat(Array(11).fill(11))
  for (let r = 1; r <= 14; r++) {
    state = state.map((_, i) => sbox[state[(i + 4 * (i % 4)) % 16]])
    if (r !== 14) {
      for (let i = 0; i < 16; i += 4) {
        const col = state.slice(i, i + 4)
        const sum = col.reduce((a, b) => a ^ b)
        for (let j = 0; j < 4; j++) state[i + j] ^= sum ^ twice(col[j] ^ col[(j + 1) % 4])
      }
    }
    state = state.map((v, i) => v ^ key[16 * r + i])
  }
  function encode(bytes) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    let encoded = ''
    for (let i = 0; i < 16; i += 3) {
      const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | (bytes[i + 2] || 0)
      encoded +=
        chars[n >> 18] +
        chars[(n >> 12) & 63] +
        (i === 15 ? '==' : chars[(n >> 6) & 63] + chars[n & 63])
    }
    return encoded
  }
  return { ProfileID: encode(state), IV: encode(iv) }
}

export async function fetch({ input, tools }) {
  const apn = parcelId(input) + '0000'
  const config = await tools.http.get('https://arcpropertyinfo.sbcounty.gov/config.js')
  if (config.status !== 200) throw Error('govPIMS config HTTP ' + config.status)
  const response = await tools.http.request({
    url: 'https://arcportal.sbcounty.gov:2031/api/SQLData/SQLGatherParcelReportDataFromAPN/',
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    json: { apn, ...publicProfile(config.json().PC) },
  })
  if (response.status !== 200) throw Error('govPIMS report HTTP ' + response.status)
  const report = response.json()
  if (
    !report.parcelMainData?.length ||
    report.parcelMainData.some((row) => row.f_PARCEL_NBR !== apn)
  ) {
    throw Error('Missing or mismatched govPIMS parcel')
  }
  if (
    !report.sfrCharacteristicsList?.some(
      (row) => row.sfr_SFRS_PARCEL_NBR === apn && !row.sfr_SFRS_THRU?.trim(),
    )
  ) {
    throw Error('No current residential structure on this parcel')
  }
  await tools.capture.save('report', response)
}
