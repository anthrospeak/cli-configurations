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
  for (const mode of [
    'residential',
    'land',
    'oby',
    'dek_profile',
    'value_history_main',
    'permits_summary',
  ]) {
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

  // The parcel's Sales report is generated and retrieved in one CLI cookie jar.
  const report = await tools.http.request({
    method: 'GET',
    url: root + '/reports/ShowReport.aspx',
    multiValueQueryString: {
      reportClass: ['CSVSales'],
      parid: [id],
      taxyr: [year],
      jur: ['000'],
      internal: [''],
    },
  })
  if (report.status !== 200) throw Error('Missing Sales report')
  const location = tools.cheerio.load(report.text())('body').attr('onload')
  const key = /^window\.location = 'showreport\.aspx\?internal=csv&d=([0-9a-f-]{36})'$/i.exec(
    location,
  )?.[1]
  if (!key) throw Error('Unexpected Sales export')
  await tools.capture.save('report', report)
  const csv = await tools.http.request({
    method: 'GET',
    url: root + '/reports/showreport.aspx',
    multiValueQueryString: { internal: ['csv'], d: [key] },
  })
  const lines = csv.text().trim().split(/\r?\n/)
  if (
    csv.status !== 200 ||
    lines.length < 2 ||
    lines.slice(1).some((line) => !line.startsWith('"' + id + '",'))
  )
    throw Error('Missing or conflicting exported parcel')
  await tools.capture.save('transfers', csv)
}
