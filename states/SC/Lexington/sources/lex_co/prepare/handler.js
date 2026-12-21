const url = 'https://www.lex-co.com/PropSearchAPI/sales'
const validId = (id) =>
  typeof id === 'string' && /^\d{6}-\d{2}-\d{3}$/.test(id) && id !== '000000-00-000'
function sales(rows, id) {
  if (!Array.isArray(rows) || !rows.length || rows.some((r) => r.tms?.trim() !== id.replace(/-/g, '')))
    throw Error('Missing or conflicting Lexington sales')
  return rows
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'parcel_id') ||
    !validId(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Expected parcel_id only, as a dashed Lexington TMS')
  const id = input.parcel_id
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: { taxMap: [id.replace(/-/g, '')] },
  })
  if (response.status !== 200) throw Error('Lexington sales HTTP ' + response.status)
  sales(response.json(), id)
  await tools.capture.save('sales', response)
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
