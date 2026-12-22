async function acquireParcel({ input, params = {}, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^[A-Z0-9]{3,5} +[A-Z0-9]{3,6}$/.test(input.parcel_id) ||
    Object.keys(params).length
  )
    throw Error('Expected only the original string parcel_id')
  const id = input.parcel_id
  const root = 'https://forsythproperty.assurancegov.com/Property/'
  const search = await tools.http.request({
    url: root + 'Search',
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body:
      'PropertySearchYear=0&PropertySearchType=parcel&SearchCriteria.Criteria1=' +
      encodeURIComponent(id),
  })
  const raw = /"data":\{"Data":(\[.*?\]),"Total":(\d+)/.exec(search.body.toString())
  if (search.status !== 200 || !raw) throw Error('Missing public tax history')
  const rows = JSON.parse(raw[1])
  if (
    !rows.length ||
    rows.length !== Number(raw[2]) ||
    rows.some((r) => r.ParcelNumber !== id || r.PropertyType !== 'Real')
  )
    throw Error('Incomplete or ambiguous parcel search')

  // Open balances add a session-specific payment form to both detail pages.
  // A settled year's Summary still contains the entire assessment history.
  const sorted = rows.sort((a, b) => b.tyYEAR - a.tyYEAR)
  const settled = sorted.find((r) => r.BalanceDue === 0)
  if (!settled || !/^[A-Z0-9]+$/.test(settled.Account) || !Number.isSafeInteger(settled.ParcelInfoID))
    throw Error('No public settled summary')
  if (/__RequestVerificationToken/i.test(search.text())) throw Error('Session-specific search form')
  await tools.capture.save('history', search)
  const query = '?pcliID=' + settled.ParcelInfoID + '&pan=' + settled.Account
  for (const page of settled === sorted[0] ? ['Summary', 'TaxBill'] : ['Summary']) {
    const result = await tools.http.get(root + page + query)
    if (result.status !== 200 || /__RequestVerificationToken/i.test(result.text()))
      throw Error('Cannot archive public ' + page)
    await tools.capture.save(page.toLowerCase(), result)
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
