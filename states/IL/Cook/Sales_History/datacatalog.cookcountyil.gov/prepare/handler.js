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

export async function fetch({ input, params, tools }) {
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
