const pages = {
  land: 'land',
  values: 'value_history',
  profile: 'dek_profile',
  exemptions: 'dek_exemptions',
  sales: 'dek_sales',
  residential: 'residential',
}
async function acquireParcel({ input, params, tools }) {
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
  async function save(key, mode, extra = {}) {
    const response = await tools.http.request({
      url: 'https://publicaccess.dekalbtaxga.gov/datalets/datalet.aspx',
      method: 'GET',
      multiValueQueryString: { mode: [mode], UseSearch: ['no'], pin: [id], ...extra },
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
    return $
  }
  for (const [key, mode] of Object.entries(pages)) {
    let $ = await save(key, mode)
    if (key !== 'sales') continue
    // Each detail card supplies additional buyers and sellers for one register row.
    const total = $('table[id="Sales"] tr')
      .toArray()
      .filter((r) => $(r).find('td.DataletData').length).length
    if (total > 200) throw Error('Sales history exceeds the capture limit')
    for (let n = 2; n <= total; n++) {
      const next = $('a.NavArrows[title="next page"]').attr('href') || ''
      const match =
        /^\.\.\/Datalets\/Datalet\.aspx\?mode=dek_sales&UseSearch=no&pin=([^&]+)&jur=(\d+)&taxyr=(\d{4})&card=(\d+)&item=1&State=(1\|\d+\|?)&items=1$/i.exec(
          next,
        )
      if (
        !match ||
        decodeURIComponent(match[1].replace(/\+/g, ' ')) !== id ||
        Number(match[4]) !== n
      )
        throw Error('Invalid next sales card')
      $ = await save('sale' + n, mode, {
        jur: [match[2]],
        taxyr: [match[3]],
        card: [match[4]],
        item: ['1'],
        State: [match[5]],
        items: ['1'],
      })
      if (
        !$('.holder')
          .text()
          .replace(/\s+/g, ' ')
          .includes('Sales Detail ' + n + ' of ' + total + ' ')
      )
        throw Error('Unexpected sale detail page')
    }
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
