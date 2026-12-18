const pages = {
  land: 'land',
  values: 'value_history',
  profile: 'dek_profile',
  exemptions: 'dek_exemptions',
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).length !== 1 ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{2}[- ]?\d{3}[- ]?\d{2}[- ]?\d{3}$/.test(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Supply only a DeKalb parcel_id string')
  const id = input.parcel_id.replace(/[- ]/g, '').replace(/^(..)(...)(..)(...)$/, '$1 $2 $3 $4')
  if (/^(?:0+|9+)$/.test(id.replace(/ /g, ''))) throw Error('Placeholder parcel identifier')
  let street
  for (const [key, mode] of Object.entries(pages)) {
    const response = await tools.http.request({
      url: 'https://publicaccess.dekalbtaxga.gov/datalets/datalet.aspx',
      method: 'GET',
      multiValueQueryString: { mode: [mode], UseSearch: ['no'], pin: [id] },
    })
    if (response.status !== 200) throw Error('DeKalb ' + key + ' HTTP ' + response.status)
    const $ = tools.cheerio.load(response.text())
    const text = (sel) => $(sel).text().replace(/\s+/g, ' ').trim()
    const line = text('td.DataletHeaderBottom[align=right]')
    if (
      /withheld by request|\bTEST PARCEL\b/i.test(
        text('td.DataletHeaderBottom') + ' ' + text('.holder'),
      )
    )
      throw Error('Withheld or test record')
    if (
      text('td.DataletHeaderTop') !== 'PARID: ' + id ||
      $('#hdPin').attr('value') !== id ||
      $('#hdXPin').attr('value') !== id ||
      $('#hdMode').attr('value') !== mode.toUpperCase() ||
      !/^[1-9]\d* .+/.test(line) ||
      (street && street !== line)
    )
      throw Error('Missing or conflicting DeKalb parcel, page or situs on ' + key)
    street = line
    await tools.capture.save(key, response)
  }
}
