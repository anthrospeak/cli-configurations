const url =
  'https://maps8.stlouis-mo.gov/arcgis/rest/services/ASSESSOR/Assessor_Public_Parcels/MapServer/11/query'
const field = 'ParcelId'
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
function one(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !data.features[0]?.attributes
  )
    throw Error('Expected exactly one complete City of St. Louis feature')
  return data.features[0].attributes
}
function checkId(id) {
  if (typeof id !== 'string' || !/^\d{11}$/.test(id) || /^0+$/.test(id))
    throw Error('Invalid city parcel identifier')
  return id
}

function query(id) {
  return {
    where: [field + "='" + checkId(id) + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function select(data, id) {
  const a = one(data)
  if (a[field] !== checkId(id) || !clean(a.SITEADDR))
    throw Error('City parcel identifier or situs mismatch')
  return a
}

function saleDate(a) {
  if (!a.ResSaleDate) return null
  if (!Number.isSafeInteger(a.ResSaleDate) || a.ResSaleDate % 86400000 !== 0)
    throw Error('Invalid residential sale date')
  const iso = new Date(a.ResSaleDate).toISOString().slice(0, 10)
  if (iso <= '1901-01-01' || (a.LastDate && a.ResSaleDate > a.LastDate))
    throw Error('Unsupported sale date')
  return iso
}
function reference(a) {
  return (
    a.RecDailyDate === a.ResSaleDate &&
    /^\d+$/.test(a.RecBookNum) &&
    Number(a.RecBookNum) > 0 &&
    Number.isSafeInteger(a.RecPageNum) &&
    a.RecPageNum > 0
  )
}
function allocation(a) {
  const date = saleDate(a)
  if (!date || !a.ResSalePrice || a.ResSalePrice <= 1) return null
  if (!Number.isFinite(a.ResSalePrice)) throw Error('Invalid consideration')
  const parts = [
    "(ResSaleDate = DATE '" +
      date +
      "' AND ResSalePrice=" +
      a.ResSalePrice +
      ')',
  ]
  if (reference(a))
    parts.push(
      "(RecBookNum='" + a.RecBookNum + "' AND RecPageNum=" + a.RecPageNum + ')',
    )
  if (
    a.RecDailyDate === a.ResSaleDate &&
    Number.isSafeInteger(a.RecDailyNum) &&
    a.RecDailyNum > 0
  )
    parts.push(
      "(RecDailyDate = DATE '" +
        date +
        "' AND RecDailyNum=" +
        a.RecDailyNum +
        ')',
    )
  return { where: [parts.join(' OR ')], returnCountOnly: ['true'], f: ['json'] }
}
function count(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid sale allocation count')
  return data.count
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only parcel_id is accepted')
  async function get(key, multiValueQueryString, check) {
    const r = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString,
    })
    if (r.status !== 200) throw Error('City GIS HTTP ' + r.status)
    const result = check(r.json())
    await tools.capture.save(key, r)
    return result
  }
  const id = input.parcel_id
  const a = await get('source', query(id), (d) => select(d, id))
  const q = allocation(a)
  if (q) await get('allocation', q, count)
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
