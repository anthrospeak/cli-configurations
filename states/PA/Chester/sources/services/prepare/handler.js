// County of Chester, PA, Parcels (CC BY-NC-SA 3.0).
// https://www.arcgis.com/home/item.html?id=743f6f125f1e41589c0c9841d65a0ade
const url =
  'https://services.arcgis.com/G4S1dGvn7PIgYd6Y/arcgis/rest/services/Parcels_owners/FeatureServer/0/query'
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function query(id) {
  if (typeof id !== 'string' || id.length > 15 || !/^\d{1,2}-[0-9A-Z]+(?:[.-][0-9A-Z]+)+$/.test(id))
    throw Error('Expected Chester UPI as text')
  return {
    where: ["UPI='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw Error('Expected one complete parcel')
  const feature = data.features[0],
    r = feature.attributes
  if (
    !r ||
    typeof r.UPI !== 'string' ||
    Number(r.UPI.split('-')[0]) !== r.MUNI ||
    !r.MUNI ||
    r.POLY_PER_PARCEL > 1 ||
    ![1000, 1011, 1033].includes(r.CODE)
  )
    throw Error('Ambiguous parcel or district')
  if (
    r.AD_ROLE !== 1 ||
    !Number.isSafeInteger(r.ST_NUM) ||
    r.ST_NUM < 1 ||
    !upper(r.ST_NAME) ||
    !upper(r.LOC_ADDRESS)
  )
    throw Error('Missing primary situs')
  return feature
}

function transfer(r) {
  // The published date is the recording of the latest deed, not a closing date.
  const t = r.DEED_REC_DATE
  if (t == null || t === 0) return null
  if (!Number.isSafeInteger(t) || t < Date.UTC(1901, 0, 1) || t > Date.now())
    throw Error('Invalid deed date')
  const date = new Date(t).toISOString().slice(0, 10)
  const book = clean(r.BOOK),
    page = clean(r.PAGE)
  for (const k of ['BOOK', 'PAGE'])
    if (clean(r[k]) && (typeof r[k] !== 'string' || !/^[A-Z0-9.-]+$/i.test(clean(r[k]))))
      throw Error('Invalid deed reference')
  const price = r.LAST_SALE_PRICE
  if (price != null && (!Number.isSafeInteger(price) || price < 0))
    throw Error('Invalid sale price')
  // Check only the same deed reference on this layer. Do not fetch other owners.
  const countQuery =
    price > 0 && book && page && !/^0+$/.test(book) && !/^0+$/.test(page)
      ? {
          where: ["BOOK='" + book + "' AND PAGE='" + page + "'"],
          returnCountOnly: ['true'],
          f: ['json'],
        }
      : null
  return { date, book, page, countQuery }
}
function single(data) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Number.isSafeInteger(data.count) ||
    data.count < 1
  )
    throw Error('Invalid deed count')
  return data.count === 1
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id accepted')
  async function get(multiValueQueryString) {
    const result = await tools.http.request({ method: 'GET', url, multiValueQueryString })
    if (result.status !== 200) throw Error('Chester GIS HTTP ' + result.status)
    return result
  }
  const reply = await get(query(input.parcel_id))
  const { attributes: r } = parcel(reply.json())
  if (r.UPI !== input.parcel_id) throw Error('Wrong UPI')
  await tools.capture.save('parcel', reply)

  const deed = transfer(r)

  if (deed?.countQuery) {
    const result = await get(deed.countQuery)
    single(result.json())
    await tools.capture.save('allocation', result)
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
