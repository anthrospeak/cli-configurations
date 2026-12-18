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
export async function fetch({ input, params, tools }) {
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
}
