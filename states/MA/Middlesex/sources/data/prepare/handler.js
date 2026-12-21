// City of Cambridge Assessing Department, annual property database extracts.
const url = 'https://data.cambridgema.gov/resource/eey2-rv59.json'
const clean = (s) =>
  s == null ? '' : String(s).trim().toUpperCase().replace(/\s+/g, ' ')
function query(id) {
  if (
    typeof id !== 'string' ||
    !/^\d+[A-Z]?-\d+[A-Z]?(?:-[A-Z0-9]+)*$/.test(id) ||
    !/[1-9]/.test(id)
  )
    throw Error('Expected a Cambridge assessor map-lot ID')
  return { map_lot: [id], $order: ['yearofassessment DESC'], $limit: ['101'] }
}
function unit(r) {
  const value = clean(r.unit)
  return value === 'NONE' ? '' : value
}
function records(rows, id) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 100)
    throw Error('No or excessive Cambridge history')
  const latest = rows[0]
  let prior = Infinity
  for (const a of rows) {
    const year = Number(a.yearofassessment)
    if (
      a.map_lot !== id ||
      (clean(a.gisid) &&
        clean(a.gisid) !== 'NONE' &&
        clean(a.gisid) !== id &&
        !unit(a)) ||
      !/^[1-9]\d*$/.test(a.pid) ||
      a.pid !== latest.pid ||
      a.bldgnum !== '1' ||
      !Number.isSafeInteger(year) ||
      year < 2016 ||
      year >= prior ||
      year > 2100 ||
      !clean(a.address) ||
      clean(a.address) !== clean(latest.address) ||
      unit(a) !== unit(latest) ||
      (/^102/.test(a.stateclasscode) && !unit(a))
    )
      throw Error('Conflicting Cambridge history, building or situs')
    prior = year
  }
  return latest
}
// Each fiscal row repeats its last known sale. Reconcile references before deduplication.
function sales(rows) {
  const events = new Map()
  for (const a of rows) {
    if (
      !a.saledate ||
      /^(?:1899-12-3[01]|1900-01-01|1970-01-01)T/.test(a.saledate)
    )
      continue
    const d = a.saledate.slice(0, 10)
    if (
      !/^(18|19|20)\d\d-\d\d-\d\dT00:00:00(\.000)?$/.test(a.saledate) ||
      new Date(d).toISOString().slice(0, 10) !== d ||
      Number(d.slice(0, 4)) > Number(a.yearofassessment)
    )
      throw Error('Invalid reported transfer')
    const m = /^(\d+)\s*\/\s*(\d+)$/.exec(clean(a.book_page))
    const ref =
      m && Number(m[1]) && Number(m[2]) ? { book: m[1], page: m[2] } : null
    const event = events.get(d) || { date: d, price: null, ref: null }
    if (
      ref &&
      event.ref &&
      (Number(ref.book) !== Number(event.ref.book) ||
        Number(ref.page) !== Number(event.ref.page))
    )
      throw Error('Conflicting transfer references')
    if (ref && !event.ref) event.ref = ref
    const price = Number(a.saleprice)
    if (price > 0 && Number.isSafeInteger(price)) {
      if (event.price !== null && event.price !== price)
        throw Error('Conflicting sale amounts')
      event.price = price
    }
    events.set(d, event)
  }
  return [...events.values()].sort((a, b) => (a.date < b.date ? 1 : -1))
}
function allocation(event) {
  if (!(event.price > 1)) return null
  const same =
    "saledate='" + event.date + "T00:00:00' AND saleprice=" + event.price
  const ref = event.ref
  const refs = ref
    ? [0, 1, 2, 3, 4].map(
        (n) => "'" + ref.book + '/' + ' '.repeat(n) + ref.page + "'",
      )
    : []
  const where = ref
    ? '(' + same + ') OR book_page IN (' + refs.join(',') + ')'
    : same
  return { $select: ['count(distinct map_lot) as parcels'], $where: [where] }
}
function unique(data) {
  if (
    !Array.isArray(data) ||
    data.length !== 1 ||
    !/^[1-9]\d*$/.test(data[0].parcels)
  )
    throw Error('Missing allocation count')
  return data[0].parcels === '1'
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    Object.keys(params || {}).length
  )
    throw Error('Only parcel_id is accepted')
  async function get(name, q) {
    const r = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: q,
    })
    if (r.status !== 200) throw Error('Cambridge property HTTP ' + r.status)
    const data = r.json()
    await tools.capture.save(name, r)
    return data
  }
  const id = input.parcel_id
  const rows = await get('history', query(id))
  records(rows, id)
  for (const [i, event] of sales(rows).entries()) {
    const q = allocation(event)
    if (q) unique(await get('allocation' + i, q))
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
