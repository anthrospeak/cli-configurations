const root = 'https://baldwinproperty.countygovservices.com/Property/'
const post = (id, y) =>
  'PropertySearchYear=' + y + '&PropertySearchType=parcel&SearchCriteria.Criteria1=' + id
const summary = (r) => root + 'Summary?pcliID=' + r.pcliID + '&pan=' + r.panNUMBER
function latest(rows) {
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.some((r) => !Number.isInteger(r.id) || r.id < 1900 || r.displayText !== String(r.id))
  )
    throw Error('Invalid list of published years')
  return Math.max(...rows.map((r) => r.id))
}
function result(html, id, year) {
  const raw = /"data":\{"Data":(\[.*?\]),"Total":(\d+)/.exec(html)
  const rows = raw ? JSON.parse(raw[1]) : []
  // The portal also returns personal accounts suffixed to this parcel. Never select those.
  const real = rows.filter((x) => x.ParcelNumber === id)
  const r = real[0]
  if (
    real.length !== 1 ||
    rows.length !== Number(raw[2]) ||
    rows.some(
      (x) =>
        x !== r &&
        !(
          x.PropertyType === 'Personal' &&
          typeof x.ParcelNumber === 'string' &&
          x.ParcelNumber.startsWith(id) &&
          /^\d+$/.test(x.ParcelNumber.slice(16))
        ),
    ) ||
    r.ParcelNumber !== id ||
    r.ParcelNumberFormatted.replace(/[.-]/g, '') !== id ||
    r.tyYEAR !== year ||
    r.tyYEAR_BILLING !== year ||
    r.IsPersonalTax !== false ||
    r.TaxType !== 'REAL' ||
    r.PropertyType !== 'Real' ||
    !Number.isSafeInteger(r.ParcelInfoID) ||
    r.ParcelInfoID <= 0 ||
    ![r.PIN, r.Account].every((s) => typeof s === 'string' && /^\d+$/.test(s))
  )
    throw Error('Missing or ambiguous real parcel')
  return r
}
function years(html, r) {
  const m = /"dataSource":(\[\{"DisplayText":.*?\}\])/.exec(html)
  const list = m ? JSON.parse(m[1]) : []
  if (
    !list.some(
      (x) => x.TaxYear === r.tyYEAR && x.panNUMBER === r.Account && x.pcliID === r.ParcelInfoID,
    ) ||
    new Set(list.map((x) => x.TaxYear)).size !== list.length ||
    new Set(list.map((x) => x.pcliID)).size !== list.length ||
    list.some(
      (x) =>
        !Number.isInteger(x.TaxYear) ||
        x.TaxYear < 1900 ||
        x.TaxYear > r.tyYEAR ||
        x.TaxYearBilling !== x.TaxYear ||
        typeof x.panNUMBER !== 'string' ||
        !/^\d+$/.test(x.panNUMBER) ||
        !Number.isSafeInteger(x.pcliID) ||
        x.pcliID <= 0 ||
        !/^\d+,\d+$/.test(x.YearData) ||
        x.YearData.split(',')[0] !== String(x.pcliID) ||
        (x.TaxYear === r.tyYEAR && x.YearData.split(',')[1] !== r.Account),
    )
  )
    throw Error('Inconsistent assessment year links')
  // YearData is the link value. panNUMBER repeats the current account even before a transfer.
  return list.map((x) => ({ ...x, panNUMBER: x.YearData.split(',')[1] }))
}
async function acquireParcel({ input, params = {}, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{16}$/.test(input.parcel_id) ||
    Object.keys(params).length
  )
    throw Error('Expected only a 16-digit parcel_id string')
  const id = input.parcel_id
  async function read(name, url, body) {
    const response = await tools.http.request(
      body
        ? {
            url,
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body,
          }
        : { url, method: 'GET' },
    )
    if (response.status !== 200 || response.url !== url)
      throw Error(name + ' HTTP ' + response.status)
    if (
      /__RequestVerificationToken|sessionid|access_token|password|api[_-]?key|set-cookie/i.test(
        response.text(),
      )
    )
      throw Error('Cannot archive session-specific form')
    await tools.capture.save(name, response)
    return response.text()
  }
  const year = latest(JSON.parse(await read('years', root + 'ValidTaxYears')))
  const r = result(await read('search', root + 'Search', post(id, year)), id, year)
  const html = await read('current', summary({ pcliID: r.ParcelInfoID, panNUMBER: r.Account }))
  const links = years(html, r)
  for (const item of links)
    if (item.TaxYear !== year) await read('year-' + item.TaxYear, summary(item))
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
