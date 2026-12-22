// City of Buffalo issued permit
const url = 'https://data.buffalony.gov/resource/9p2d-f3yt.json'
const fields = 'apno,issued,aptype,fees,stname,city,state,zip,sbl'
const valid = (id) => typeof id === 'string' && /^[A-Z0-9][A-Z0-9-]{1,49}$/.test(id)

function day(value) {
  return (
    typeof value === 'string' &&
    /^20\d\d-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  )
}
function timestamp(value) {
  return (
    typeof value === 'string' &&
    day(value.slice(0, 10)) &&
    /^T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}$/.test(value.slice(10))
  )
}

function query(id, issued) {
  return { $select: [fields], apno: [id], issued: [issued], $limit: ['2'] }
}
function exact(data, id, issued) {
  const rows = data
  return (
    valid(id) &&
    Array.isArray(rows) &&
    rows.length <= 1 &&
    rows.every(
      (a) =>
        a &&
        Object.keys(a).every((k) => fields.split(',').includes(k)) &&
        a.apno === id &&
        a.issued === issued &&
        timestamp(issued),
    )
  )
}

// APNO is the publisher's row identifier. Ask for one extra row so a
// crowded range fails explicitly and can be split into smaller date windows.
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || !day(from) || !day(to) || from > to)
    throw Error('INVALID_DATE_RANGE')
  const next = new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10)
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      $select: ['apno,issued'],
      $where: ["issued >= '" + from + "T00:00:00' AND issued < '" + next + "T00:00:00'"],
      $order: ['issued,apno'],
      $limit: ['5001'],
    },
  })
  if (reply.status !== 200) throw Error('LIST_UNAVAILABLE')
  const data = reply.json()
  if (!Array.isArray(data) || data.length > 5000) throw Error('INCOMPLETE_LIST')
  const seen = new Set()
  const rows = data.map((a) => {
    const id = a?.apno,
      issued = a?.issued
    if (
      !valid(id) ||
      seen.has(id) ||
      !timestamp(issued) ||
      issued.slice(0, 10) < from ||
      issued.slice(0, 10) > to
    )
      throw Error('INVALID_LIST_ROW')
    seen.add(id)
    return { request_identifier: id, issued }
  })
  return { rows, listed_count: rows.length, truncated: false, gaps: [] }
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
    .sort()
    .join(',')
  const id = input?.request_identifier,
    issued = input?.issued
  if (keys !== 'issued,request_identifier' || !timestamp(issued)) throw Error('INVALID_LIST_ROW')

  if (!valid(id) || Object.keys(params ?? {}).length) throw Error('INVALID_PARCEL_SELECTOR')
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id, issued),
  })
  if (reply.status !== 200 || !exact(reply.json(), id, issued))
    throw Error('INVALID_SOURCE_RESPONSE')
  await tools.capture.save('record', reply)
}
