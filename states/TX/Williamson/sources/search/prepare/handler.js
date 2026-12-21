// The public parcel number is the R-prefixed quick reference on this service.
// Internal numeric PropertyIDs are specific to each application.
async function acquireParcel({ input, params, tools }) {
  if (Object.keys(params ?? {}).length || Object.keys(input ?? {}).length !== 1 ||
      typeof input?.parcel_id !== 'string' || !/^R[0-9]+$/.test(input.parcel_id))
    throw Error('Expected only parcel_id as an R-prefixed string')
  const response = await tools.http.get('https://search.wcad.org/Property-Detail/PropertyQuickRefID/' + input.parcel_id)
  if (response.status !== 200) throw Error('Property detail HTTP ' + response.status)
  const html = response.text()
  const $ = tools.cheerio.load(html)
  const id = $('[id$="_View_tdPropertyID"]')
  const site = $('[id$="_View_tdPropertyAddress"]')
  if (id.length !== 1 || id.text().trim() !== input.parcel_id || site.length !== 1 ||
      !/^[1-9]\d*[A-Z]?\s/i.test(site.text().trim()) ||
      $('[id$="_View_tdGIPropertyStatus"]').text().trim() !== 'Active')
    throw Error('Missing, inactive or conflicting property detail')
  if (/__RequestVerificationToken|access_token|sessionid=|auth_token|client_secret/i.test(html))
    throw Error('Cannot capture private form state')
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
