function selector(input, params) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params || {}).length ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{14}$/.test(input.parcel_id) ||
    /^0+$/.test(input.parcel_id)
  )
    throw Error('Only a 14-digit Cook parcel_id is accepted')
  return input.parcel_id
}

// Archived residential sales have their own situs. The newer sales feed has no street.
const url = 'https://datacatalog.cookcountyil.gov/resource/5pge-nu6u.json'
function check(rows, id) {
  if (
    typeof id !== 'string' ||
    !/^\d{14}$/.test(id) ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length >= 1001 ||
    rows.some((r) => r.pin !== id)
  )
    throw Error('Missing, truncated or conflicting residential sales')
}

async function acquireParcel({ input, params, tools }) {
  const id = selector(input, params)
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      pin: [id],
      $limit: ['1001'],
      $order: ['sale_date DESC,doc_no DESC'],
    },
  })
  if (response.status !== 200)
    throw Error('Cook residential sales HTTP ' + response.status)
  check(response.json(), id)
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
