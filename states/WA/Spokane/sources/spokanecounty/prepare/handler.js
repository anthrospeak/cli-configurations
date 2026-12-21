// Spokane County Treasurer, noncommercial use. No commercial use of lists of individuals.
// https://gisdatacatalog-spokanecounty.opendata.arcgis.com/pages/treasurer-data-disclaimer
// Layout: https://spokanecounty.maps.arcgis.com/sharing/rest/content/items/79de680443ee482cab3b9ac311771844/data
const url =
  'https://spokanecounty.maps.arcgis.com/sharing/rest/content/items/bd239ac5aa934a6fb491caec66d6a489/data'
const parcelPattern = /^(?!00000\.0000$)\d{5}\.\d{4}$/
function validId(id) {
  if (typeof id !== 'string' || !parcelPattern.test(id) || !/[1-9]/.test(id))
    throw Error('Invalid Spokane parcel')
  return id
}

// Pin this year's single pipe-delimited statement export. Reject layout changes.
function archive(b) {
  const u16 = (i) => b[i] | (b[i + 1] << 8)
  const u32 = (i) => (u16(i) | (u16(i + 2) << 16)) >>> 0
  const end = b.length - 22,
    cd = u32(end + 16),
    start = 30 + u16(26) + u16(28)
  if (
    b.length !== 29420780 ||
    u32(end) !== 0x06054b50 ||
    u16(end + 10) !== 1 ||
    u32(cd) !== 0x02014b50 ||
    u32(0) !== 0x04034b50 ||
    u16(6) !== 8 ||
    u16(8) !== 8 ||
    u32(cd + 42) !== 0 ||
    String.fromCharCode(...b.subarray(30, 30 + u16(26))) !==
      '2026ts_Dec04.txt' ||
    u32(cd + 16) !== 3349003135 ||
    u32(cd + 20) !== 29420578 ||
    u32(cd + 24) !== 402239226 ||
    start + 29420578 + 16 !== cd ||
    u32(cd - 12) !== 3349003135
  )
    throw Error('Incomplete or changed 2026 Spokane statement archive')
  return b.subarray(start, cd)
}
function selector(input, params) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id as text is accepted')
  return validId(input.parcel_id.replace(/^063-/, ''))
}

async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const r = await tools.http.get(url)
  if (r.status !== 200) throw Error('Tax archive HTTP ' + r.status)
  archive(r.body)
  // The label carries only the selector. Require matching situs and year in the archive offline.
  await tools.capture.save('statement-' + id.replace('.', '-'), r)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
