// The public parcel number is the R-prefixed quick reference on this service.
// Internal numeric PropertyIDs are specific to each application.
export async function fetch({ input, params, tools }) {
  if (Object.keys(params ?? {}).length || Object.keys(input ?? {}).length !== 1 ||
      typeof input?.parcel_id !== 'string' || !/^R[0-9]+$/.test(input.parcel_id))
    throw Error('Expected only parcel_id as an R-prefixed string')
  const response = await tools.http.get('https://tax.wilcotx.gov/Property-Detail/PropertyQuickRefID/' + input.parcel_id)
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
