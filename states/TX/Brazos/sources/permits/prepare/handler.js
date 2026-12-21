// City of College Station Open Data, Permits - Master Dataset. Dates are local calendar values.
const url = 'https://data.cstx.gov/resource/hrbn-znt6.json'
const fields =
  'id,permit_number,issued_date,applied_date,permit_type,permit_subtype,current_status,address_1,address_2,city,state,zip,site_apn'
function timestamp(v) {
  return (
    typeof v === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}$/.test(v) &&
    Number.isFinite(Date.parse(v + 'Z')) &&
    new Date(v + 'Z').toISOString() === v + 'Z'
  )
}
function selector(r) {
  return (
    Object.keys(r ?? {})
      .sort()
      .join() === 'id,issued_date,permit_number' &&
    timestamp(r.issued_date) &&
    typeof r.id === 'string' &&
    /^[A-Z0-9_-]{1,20}:\d{1,32}$/i.test(r.id) &&
    typeof r.permit_number === 'string' &&
    /^[A-Z0-9][A-Z0-9./-]{0,63}$/i.test(r.permit_number)
  )
}
function query(r) {
  return {
    $select: [fields],
    id: [r.id],
    permit_number: [r.permit_number],
    issued_date: [r.issued_date],
    $limit: ['2'],
  }
}
function matches(rows, r) {
  if (!Array.isArray(rows) || rows.length !== 1) return false
  const x = rows[0]
  return (
    x?.id === r.id &&
    x.permit_number === r.permit_number &&
    x.issued_date === r.issued_date &&
    Object.keys(x).every((k) => fields.split(',').includes(k) && typeof x[k] === 'string')
  )
}
export async function list({ from, to, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    from > to ||
    ![from, to].every((day) => timestamp(day + 'T00:00:00.000'))
  )
    throw Error('INVALID_DATE_RANGE')
  const res = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      $select: ['id,permit_number,issued_date'],
      $where: ["issued_date between '" + from + "T00:00:00.000' and '" + to + "T23:59:59.999'"],
      $order: ['issued_date,permit_number,id'],
      $limit: ['1000'],
    },
  })
  if (res.status !== 200) throw Error('LIST_HTTP_FAILURE')
  const rows = res.json()
  if (!Array.isArray(rows) || rows.length >= 1000) throw Error('NARROW_DATE_RANGE')
  const seen = new Set()
  for (const r of rows) {
    if (
      !selector(r) ||
      seen.has(r.id) ||
      r.issued_date.slice(0, 10) < from ||
      r.issued_date.slice(0, 10) > to
    )
      throw Error('INVALID_PERMIT_LIST_ROW')
    seen.add(r.id)
  }
  return rows
}
export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length || !selector(input)) throw Error('INVALID_PERMIT_SELECTOR')
  const res = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(input) })
  if (res.status !== 200) throw Error('PERMIT_HTTP_FAILURE')
  if (!matches(res.json(), input)) throw Error('INVALID_PERMIT_RESPONSE')
  await tools.capture.save('permit', res)
}
