function check(ok, message) {
  if (!ok) throw Error(message)
}
// ORPTS identifies a parcel by SWIS plus its exact local print key.
function key(id) {
  check(
    typeof id === 'string' && /^31\d{4}\d{3}\.\d{0,3}-\d{2,4}-\d{2,3}\.\d{1,3}$/.test(id),
    'Invalid SWIS/print key',
  )
  return { swis: id.slice(0, 6), print: id.slice(6) }
}
// NY Department of Taxation and Finance, Property Assessment Data from Local Assessment Rolls.
const url = 'https://data.ny.gov/resource/7vem-aaz7.json'
// Ask the publisher for only the fields used as evidence. Do not capture owner
// identities, mail addresses, exemption applications or unrelated columns.
const fields = [
  'assessment_land',
  'assessment_total',
  'county_name',
  'county_taxable_value',
  'full_market_value',
  'municipality_code',
  'municipality_name',
  'parcel_address_number',
  'parcel_address_street',
  'parcel_address_suff',
  'print_key_code',
  'property_class',
  'property_class_description',
  'roll_year',
  'school_taxable',
  'swis_code',
]
function query(id) {
  const { swis, print } = key(id)
  return {
    $select: [fields.join(',')],
    swis_code: [swis],
    print_key_code: [print],
    county_name: ['Onondaga'],
    $order: ['roll_year DESC'],
    $limit: ['101'],
  }
}
export async function fetch({ input, params, tools }) {
  const names = Object.keys(input || {})
  check(
    !Object.keys(params || {}).length &&
      names.length === 1 &&
      ['parcel_id', 'request_identifier'].includes(names[0]),
    'INVALID_PARCEL_SELECTOR',
  )
  const id = input[names[0]]
  const response = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: query(id),
  })
  check(response.status === 200, 'ASSESSMENT_HTTP_ERROR')
  const data = response.json()
  const { swis, print } = key(id)
  check(Array.isArray(data) && data.length && data.length < 101, 'INCOMPLETE_ROLL_RESPONSE')
  check(
    data.every(
      (row) =>
        row &&
        Object.keys(row).every((k) => fields.includes(k)) &&
        row.county_name === 'Onondaga' &&
        row.swis_code === swis &&
        row.print_key_code === print,
    ),
    'INVALID_ROLL_RESPONSE',
  )
  await tools.capture.save('assessment', response)
}
