// City of Buffalo valuation sales
const url = 'https://data.buffalony.gov/resource/tndx-c4xz.json'
const fields = 'print_key,st_no,st_name,sale_date,sale_price,class_code'
const valid = (id) =>
  typeof id === 'string' && /^\d{1,3}(?:\.\d*)?-\d+(?:\.\d+)?-\d+(?:\.\d+)?$/.test(id)

function query(id) {
  return { $select: [fields], print_key: [id], $order: ['sale_date DESC'], $limit: ['2'] }
}
function exact(data, id) {
  const rows = data
  return (
    valid(id) &&
    Array.isArray(rows) &&
    rows.length <= 1 &&
    rows.every(
      (a) => a && Object.keys(a).every((k) => fields.split(',').includes(k)) && a.print_key === id,
    )
  )
}

export async function fetch({ input, params, tools }) {
  const keys = Object.keys(input ?? {})
    .sort()
    .join(',')
  const id = input?.request_identifier ?? input?.parcel_id
  if (keys !== 'request_identifier' && keys !== 'parcel_id') throw Error('INVALID_PARCEL_SELECTOR')

  if (!valid(id) || Object.keys(params ?? {}).length) throw Error('INVALID_PARCEL_SELECTOR')
  const reply = await tools.http.request({ url, method: 'GET', multiValueQueryString: query(id) })
  if (reply.status !== 200 || !exact(reply.json(), id)) throw Error('INVALID_SOURCE_RESPONSE')
  await tools.capture.save('record', reply)
}
