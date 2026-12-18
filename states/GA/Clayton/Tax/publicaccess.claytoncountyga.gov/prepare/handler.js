export async function fetch({ input, params = {}, tools }) {
  const id = input?.parcel_id
  if (
    Object.keys(params).length ||
    typeof id !== 'string' ||
    Object.keys(input).length !== 1 ||
    !/^\d{5}[A-Z]? [A-Z0-9]{4,7}$/.test(id)
  )
    throw Error('Expected only parcel_id with the internal space')
  const root = 'https://publicaccess.claytoncountyga.gov'
  let street, year
  async function card(mode, prior) {
    const page = await tools.http.request({
      method: 'GET',
      url: root + '/Datalets/Datalet.aspx',
      multiValueQueryString: {
        mode: [mode],
        UseSearch: ['no'],
        pin: [id],
        ...(prior ? { taxyr: [prior] } : {}),
      },
    })
    if (page.status !== 200) throw Error('Clayton HTTP ' + page.status)
    const $ = tools.cheerio.load(page.text())
    const tidy = (s) => s.replace(/\s+/g, ' ').trim()
    const site = tidy($('h1 td.DataletHeaderBottom[align="right"]').text()).toUpperCase()
    const y = $('#hdXTaxYr').attr('value')
    if (
      $('#hdXPin').attr('value') !== id ||
      $('#hdPin').attr('value') !== id ||
      tidy($('h1 td.DataletHeaderTop').first().text()) !== 'PARID: ' + id ||
      $('#hdMode').attr('value') !== mode.toUpperCase() ||
      !/^\d{4}$/.test(y) ||
      (prior || year || y) !== y ||
      !/^[1-9]\d*[A-Z]? [A-Z0-9]/.test(site) ||
      /\b(?:UNKNOWN|UNASSIGNED|TBD|NONE|NULL|VACANT|NO ADDRESS|N\/A)\b/.test(site) ||
      (street && street !== site)
    )
      throw Error('Missing or conflicting Clayton ' + mode + ' record')
    year = year || y
    street = site
    await tools.capture.save(mode.replace(/_/g, '-') + (prior ? '-' + prior : ''), page)
    return $
  }
  for (const mode of ['dek_profile', 'value_history_main', 'tax_by_authority']) {
    const $ = await card(mode)

    if (mode === 'dek_profile') {
      const years = $('#DTLNavigator_ddTaxYear option')
        .toArray()
        .map((el) => $(el).attr('value'))
      if (!years.includes(year) || years.some((y) => !/^\d{4}$/.test(y) || y > year))
        throw Error('Invalid tax navigator')
      for (const y of years) if (y !== year) await card(mode, y)
    }
  }
}
