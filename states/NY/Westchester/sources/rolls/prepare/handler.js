// ORPTS publishes SWIS and local print key. Use that exact pair as one string.
// Never reconstruct a print key from a numeric SBL or look up another source.
function key(id) {
  if (typeof id !== 'string' || !/^55\d{4}[A-Z0-9][A-Z0-9. -]{0,49}$/.test(id)) return null
  return { swis: id.slice(0, 6), print: id.slice(6) }
}

const url = 'https://data.ny.gov/resource/7vem-aaz7.json'
const fields = [
  'roll_year',
  'county_name',
  'swis_code',
  'print_key_code',
  'municipality_code',
  'municipality_name',
  'property_class',
  'parcel_address_number',
  'parcel_address_street',
  'parcel_address_suff',
  'assessment_land',
  'assessment_total',
  'full_market_value',
  'county_taxable_value',
  'school_taxable',
]
function query(id) {
  const { swis, print } = key(id)
  // No date filter. The 101st row is an overflow sentinel, never a truncated success.
  return {
    $select: [fields.join(',')],
    swis_code: [swis],
    print_key_code: [print],
    county_name: ['Westchester'],
    $limit: ['101'],
    $order: ['roll_year DESC'],
  }
}
function matches(data, id) {
  const { swis, print } = key(id)
  return (
    Array.isArray(data) &&
    data.length > 0 &&
    data.length < 101 &&
    data.every(
      (a) =>
        a?.county_name === 'Westchester' &&
        a.swis_code === swis &&
        a.print_key_code === print &&
        Object.keys(a).every((k) => fields.includes(k)),
    )
  )
}

export async function fetch({ input, params, tools }) {
  const keys = input && typeof input === 'object' && !Array.isArray(input) ? Object.keys(input) : []
  const id =
    keys.length === 1 && ['parcel_id', 'request_identifier'].includes(keys[0]) && input[keys[0]]
  if (!key(id) || Object.keys(params || {}).length) throw Error('INVALID_PARCEL_SELECTOR')
  const response = await tools.http.request({
    method: 'GET',
    url,
    multiValueQueryString: query(id),
  })
  if (response.status !== 200 || !matches(response.json(), id))
    throw Error('INVALID_PARCEL_RESPONSE')
  await tools.capture.save('assessment', response)
}
