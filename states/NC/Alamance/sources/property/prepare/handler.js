const base = 'https://property.spatialest.com/nc/alamance/'
function card(data, id) {
  const { header, sections } = data.parcel ?? {}
  const detail = sections?.[0]?.[0]
  const history = sections?.[3]?.[0]
  if (
    data.active !== true ||
    data.id !== id ||
    String(header?.parcel_number) !== id ||
    detail?.length !== 1 ||
    String(detail[0].parcel_number) !== id ||
    !/^(?!0{10})\d{10}$/.test(detail[0].map_pin) ||
    detail[0].map_pin !== header.grouping_parcel_num ||
    !header.physical_street_address?.trim() ||
    !Array.isArray(history) ||
    !history.length ||
    history.some((row) => String(row.parcel_number) !== id)
  )
    throw Error('Inactive, missing or conflicting assessor record or sales')
  return { header, detail: detail[0], history }
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof id !== 'string' ||
    !/^[1-9]\d{5}$/.test(id) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only parcel_id as a six-digit county parcel number')
  const home = await tools.http.get(base)
  if (home.status !== 200) throw Error('Assessor portal HTTP ' + home.status)
  const csrf = tools.cheerio
    .load(home.text())('meta[name="csrf-token"]')
    .attr('content')
  if (!csrf) throw Error('Assessor session unavailable')
  const response = await tools.http.request({
    method: 'GET',
    url: base + 'api/v1/recordcard/' + id,
    headers: {
      Accept: 'application/json',
      Referer: base,
      'X-Requested-With': 'XMLHttpRequest',
      'X-CSRF-TOKEN': csrf,
    },
  })
  if (response.status !== 200)
    throw Error('Assessor card HTTP ' + response.status)
  card(response.json(), id)
  await tools.capture.save('card', response)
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
