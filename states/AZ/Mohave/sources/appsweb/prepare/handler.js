const url = 'https://appsweb.mohave.gov/data_apps/api/assessor_parcel_search/parcel_summary'
function checked(data, pin) {
  if (data?.status !== 200 || !Array.isArray(data.result) || data.result.length !== 1)
    throw Error('Expected one real property summary')
  const row = data.result[0],
    owners = row.owner_summary
  if (
    !Array.isArray(owners) ||
    owners.length !== 1 ||
    owners[0].parcel_no !== pin ||
    owners[0].account_no !== 'R' + pin.replace(/-/g, '') ||
    owners[0].flag_type ||
    !owners[0].site_address?.trim()
  )
    throw Error('Missing, restricted or conflicting situs or account')
  return row
}
async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length ||
    typeof input.parcel_id !== 'string' ||
    !/^(?:\d{8}|\d{3}-\d{2}-\d{3})[A-Z]?$/.test(input.parcel_id)
  )
    throw Error('Expected only a Mohave parcel_id')
  const pin = input.parcel_id.replace(/^(\d{3})(\d{2})(\d{3})/, '$1-$2-$3')
  const reply = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: { parcel: [pin], type: ['real'] },
  })
  if (reply.status !== 200) throw Error('Assessor HTTP ' + reply.status)
  checked(reply.json(), pin)
  await tools.capture.save('summary', reply)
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
