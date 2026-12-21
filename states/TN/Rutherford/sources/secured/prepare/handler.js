const base = 'https://secured.rutherfordcountytn.gov/OFS/WP/'
const search = 'PropertySearch/QuickPropertySearchAsync'
const form = 'RealEstate=true&AlterCriteria=True&SelectedSearch=3&SingleSearchCriteria='
const parcel = /^\d{3}[A-Z]{0,2}(?:-[A-Z0-9]{1,3})?-\d{3}\.\d{2}-(?:[A-Z0-9]+-)?[A-Z0-9]+$/
function accountFor(body, id) {
  const entries = [
    ...body.matchAll(/OnSearchGridSelectAccount\((\d+),false\);return false;" href="">([^<]+)</g),
  ]
  if (entries.length !== 1 || entries[0][2].trim() !== id)
    throw Error('No unique real property result for requested parcel')
  return entries[0][1]
}
function verify(card, history, id, key) {
  const field = (name) => card.match(new RegExp('for="' + name + ':">[^<]*</label>\\s*([^<]*)'))?.[1].trim()
  if (
    field('Map___Parcel') !== id ||
    field('Account_Number') !== key ||
    !field('Location') ||
    !history.includes('PrintHistorical(' + key + ')') ||
    history.match(/Historical Details - Map &amp; Parcel No\. ([^<]+)/)?.[1].trim() !== id
  )
    throw Error('Missing situs or conflicting WebPro record')
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (
    Object.keys(params ?? {}).length ||
    Object.keys(input ?? {}).length !== 1 ||
    typeof id !== 'string' ||
    !parcel.test(id)
  )
    throw Error('Expected parcel_id only')
  async function request(path, options = {}) {
    const response = await tools.http.request({ method: 'GET', url: base + path, ...options })
    if (response.status !== 200) throw Error('Rutherford WebPro HTTP ' + response.status)
    if (
      /sessionid|verificationtoken|password|api[_-]?key|[?&]key=|access_token|set-cookie/i.test(
        response.text(),
      )
    )
      throw Error('Cannot retain credential-bearing response')
    return response
  }
  const result = await request(search, {
    method: 'POST',
    multiValueQueryString: { Length: ['14'] },
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form + id,
  })
  const key = accountFor(result.text(), id)
  const history = await request('Historical/' + key, {
    multiValueQueryString: { 'X-Requested-With': ['XMLHttpRequest'] },
  })
  const card = await request('Print/' + key)
  verify(card.text(), history.text(), id, key)
  await tools.capture.save('result', result)
  await tools.capture.save('history', history)
  await tools.capture.save('card', card)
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
