function parcel(input, params) {
  const pin = input?.parcel_id
  if (
    typeof pin !== 'string' ||
    !/^(?!000)\d{14}$/.test(pin) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected only a Clay real estate parcel_id string')
  return pin
}
const base = 'https://gisweb.claycountymo.gov'
async function acquireParcel({ input, params, tools }) {
  const pin = parcel(input, params)
  async function read(name, path, query) {
    const response = await tools.http.request({
      method: 'GET',
      url: base + '/pub/rest/' + path,
      headers: { Referer: base + '/ps/' },
      ...(query ? { multiValueQueryString: query } : {}),
    })
    if (response.status !== 200) throw Error(name + ' HTTP ' + response.status)
    const data = response.json()
    if (
      !Array.isArray(data) ||
      data.some((row) => !row || typeof row !== 'object')
    )
      throw Error('Invalid ' + name + ' response')
    await tools.capture.save(name, response)
    return data
  }
  const rows = await read('search', 'parcels', { parcelid: [pin] })
  if (
    rows.length !== 1 ||
    rows[0].parcelid !== pin ||
    typeof rows[0].prop_id !== 'string' ||
    !/^\d+$/.test(rows[0].prop_id) ||
    !rows[0].situs?.trim()
  )
    throw Error('Missing or ambiguous parcel')
  const key = rows[0].prop_id,
    path = 'parcel/' + key
  const details = await read('detail', path)
  if (
    details.length !== 1 ||
    details[0].prop_id !== key ||
    details[0].parcelid !== pin ||
    !details[0].situs_num ||
    !details[0].situs_street
  )
    throw Error('Parcel detail mismatch')
  for (const tab of ['value', 'deeds', 'dwelling']) {
    const rows = await read(tab, path + '/' + tab)
    if (
      rows.some(
        (r) =>
          (r.prop_id != null && r.prop_id !== key) ||
          (r.parcelid != null && r.parcelid !== pin),
      )
    )
      throw Error('Wrong parcel on ' + tab)
  }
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
