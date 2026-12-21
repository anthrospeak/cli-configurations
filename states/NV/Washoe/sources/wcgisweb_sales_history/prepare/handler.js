const url =
  'https://wcgisweb.washoecounty.us/arcgis/rest/services/Assessor/Assessor_GSACAMA/MapServer/27/query'
const parcelQuery = (id) => ({
  where: ["APN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['false'],
  f: ['json'],
})
function parcel(body) {
  if (body.error || body.exceededTransferLimit || body.features?.length !== 1)
    throw Error('Expected a single Washoe parcel')
  const a = body.features[0].attributes
  const id = String(a.APN)
  if (
    !/^[1-9]\d{0,7}$/.test(id) ||
    a.STRAP !== id.padStart(8, '0') ||
    !/^\d{3}-\d{3}-\d{2}$/.test(a.PIN) ||
    a.PIN.replaceAll('-', '') !== a.STRAP
  )
    throw Error('Conflicting APN, PIN or STRAP')

  return a
}

function transfers(a) {
  const result = []
  for (const suffix of ['', '2']) {
    const ms = a['SALEDATE' + suffix],
      price = a['SALEPRICE' + suffix],
      instrument = a['instr_num' + suffix]
    if (ms == null || ms <= Date.UTC(1900, 0, 1)) continue
    if (!Number.isSafeInteger(ms) || ms % 86400000 || ms > Date.now()) throw Error('Invalid sale date')
    const date = new Date(ms).toISOString().slice(0, 10)
    const tests = []
    if (Number.isSafeInteger(price) && price > 0) {
      if (
        typeof instrument === 'string' &&
        /^[0-9A-Za-z-]+$/.test(instrument) &&
        !/^0+$/.test(instrument)
      ) {
        tests.push("instr_num='" + instrument + "'", "instr_num2='" + instrument + "'")
      }
      for (const s of ['', '2'])
        tests.push('(SALEPRICE' + s + '=' + price + ' AND SALEDATE' + s + "='" + date + "')")
    }
    result.push({ date, price, filter: tests.join(' OR ') })
  }
  if (result.length === 2 && result[0].date < result[1].date) throw Error('Sale order conflict')
  return result
}

// A price repeated on other parcels may be consideration for the whole group.
// Fetch only the aggregate count on this same layer.
const countQuery = (where) => ({ where: [where], returnCountOnly: ['true'], f: ['json'] })
function validCount(result) {
  if (
    result.error ||
    result.exceededTransferLimit ||
    !Number.isSafeInteger(result.count) ||
    result.count < 1
  )
    throw Error('Missing or inconsistent sale count')
  return result.count
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    typeof input.parcel_id !== 'string' ||
    !/^([0-9]{1,8}|\d{3}-\d{3}-\d{2})$/.test(input.parcel_id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a Washoe parcel_id string is accepted')
  const id = input.parcel_id.replaceAll('-', '').replace(/^0+/, '')
  if (!id) throw Error('Invalid parcel number')
  async function get(multiValueQueryString) {
    const res = await tools.http.request({ url, method: 'GET', multiValueQueryString })
    if (res.status !== 200) throw Error('Washoe GIS HTTP ' + res.status)
    return res
  }
  const response = await get(parcelQuery(id))
  const a = parcel(response.json())
  if (String(a.APN) !== id) throw Error('Different parcel returned')
  await tools.capture.save('parcel', response)
  // Count duplicate sale prices, without fetching other parcels.
  const sales = transfers(a)
  if (!sales.length) throw Error('No dated sale')
  for (const [i, s] of sales.entries()) {
    if (!s.filter) continue
    const count = await get(countQuery(s.filter))
    validCount(count.json())
    await tools.capture.save('count' + i, count)
  }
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
