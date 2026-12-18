const url = 'https://www.lex-co.com/PropSearchAPI/sales'
const validId = (id) =>
  typeof id === 'string' && /^\d{6}-\d{2}-\d{3}$/.test(id) && id !== '000000-00-000'
function sales(rows, id) {
  if (!Array.isArray(rows) || !rows.length || rows.some((r) => r.tms?.trim() !== id.replace(/-/g, '')))
    throw Error('Missing or conflicting Lexington sales')
  return rows
}

export async function fetch({ input, params, tools }) {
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
