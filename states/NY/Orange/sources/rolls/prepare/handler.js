// Orange numeric SBLs with a whole section and no fourth (suffix) component.
// Each local print key must round-trip to the requested, unmodified SWIS/SBL.
function key(id) {
  const parts = typeof id === 'string' && /^(33\d{4})(\d{3})000(\d{4})(\d{3})(\d{3})0000$/.exec(id)
  if (!parts) return null
  const [, swis, section, block, lot, fraction] = parts
  const whole = (s) => s.replace(/^0+/, '')
  const sublot = fraction.replace(/0+$/, '')
  if (!whole(section) || !whole(block) || !whole(lot)) return null
  const printedLot = whole(lot) + (sublot ? '.' + sublot : '')
  return {
    swis,
    print: [whole(section), whole(block), printedLot].join('-'),
    block: whole(block),
    lot: printedLot,
  }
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
    county_name: ['Orange'],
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
        a?.county_name === 'Orange' &&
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
