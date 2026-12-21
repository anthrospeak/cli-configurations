// Public Real Property Search disclaimer at /disclaimer/PublicRecords.aspx?DirURL=RealProperty.
// The search page chooses the starting roll. Each parcel has its own year menu.
const base = 'https://www.greenvillecounty.org/appsas400/RealProperty/'
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'parcel_id') || typeof id !== 'string' ||
      !/^[A-Z0-9]{13}$/.test(id) || Object.keys(params ?? {}).length)
    throw Error('Expected only a 13-character Greenville parcel_id string')
  const landing = await tools.http.get(base + 'Default.aspx')
  const option = tools.cheerio.load(landing.text())('#ctl00_body_ddl_TaxYears option[selected]')
  const first = option.attr('value')
  if (landing.status !== 200 || option.length !== 1 || !/^\d{4}$/.test(first))
    throw Error('Real Property search unavailable')
  let years
  async function detail(year) {
    const response = await tools.http.request({
      method: 'GET', url: base + 'Details.aspx',
      multiValueQueryString: { MapNumber: [id], TaxYear: [year] },
    })
    if (response.status !== 200) throw Error('No parcel detail for ' + year + ', HTTP ' + response.status)
    const $ = tools.cheerio.load(response.text())
    const map = $('table#MyData th').filter((_, e) => $(e).text().trim() === 'Map #:')
    if (map.length !== 1 || map.next('td').text().trim() !== id ||
        $('#ctl00_body_hdn_MapNumber').attr('value') !== id ||
        $('#ctl00_body_hdn_TaxYear').attr('value') !== year ||
        $('#ctl00_body_ddl_TaxYear option[selected]').attr('value') !== year)
      throw Error('Missing or conflicting roll or map number for ' + year)
    const menu = $('#ctl00_body_ddl_TaxYear option').map((_, e) => $(e).attr('value')).get().sort()
    if (menu.some(y => !/^\d{4}$/.test(y)) || !menu.includes(year) || new Set(menu).size !== menu.length ||
        (years && menu.join() !== years.join())) throw Error('Conflicting tax year menu')
    years = menu
    await tools.capture.save('roll-' + year, response)
  }
  await detail(first)
  for (const year of years) if (year !== first) await detail(year)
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
