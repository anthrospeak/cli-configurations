// NYS ORPTS Erie assessment rolls
const url = 'https://data.ny.gov/resource/7vem-aaz7.json'
const fields =
  'county_name,municipality_code,swis_code,print_key_code,municipality_name,parcel_address_number,parcel_address_street,parcel_address_suff,property_class,roll_year,assessment_land,assessment_total,full_market_value,county_taxable_value,town_taxable_value,school_taxable'
const valid = (id) =>
  typeof id === 'string' && /^14\d{4}\d{1,3}(?:\.\d*)?-\d+(?:\.\d+)?-\d+(?:\.\d+)?$/.test(id)

function query(id) {
  return {
    $select: [fields],
    county_name: ['Erie'],
    swis_code: [id.slice(0, 6)],
    print_key_code: [id.slice(6)],
    $order: ['roll_year DESC'],
    $limit: ['101'],
  }
}
function exact(data, id) {
  const rows = data
  return (
    valid(id) &&
    Array.isArray(rows) &&
    rows.length < 101 &&
    rows.every(
      (a) =>
        a &&
        Object.keys(a).every((k) => fields.split(',').includes(k)) &&
        a.swis_code === id.slice(0, 6) &&
        a.print_key_code === id.slice(6) &&
        a.county_name === 'Erie',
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
