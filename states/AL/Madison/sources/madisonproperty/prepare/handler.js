function formatted(id) {
  return id.replace(/^(\d{2})(\d{2})(\d{2})(\d)(\d{3})(\d{3})(\d{3})$/, '$1-$2-$3-$4-$5-$6.$7')
}
const root = 'https://madisonproperty.countygovservices.com/Property/Property/'
const post = (id, y) =>
  'PropertySearchYear=' + y + '&PropertySearchType=parcel&SearchCriteria.Criteria1=' + id
const summary = (r) => root + 'Summary?pcliID=' + r.pcliID + '&pan=' + r.panNUMBER
function checkYear(rows, year) {
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.some((r) => !Number.isInteger(r.id) || r.id < 1900 || r.displayText !== String(r.id))
  )
    throw Error('Invalid list of published years')
  if (!rows.some((r) => r.id === year)) throw Error('Current assessment year unavailable')
  return year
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
          x.IsPersonalTax === true &&
          x.PropertyType === 'Personal' &&
          typeof x.ParcelNumber === 'string' &&
          x.ParcelNumber.startsWith(id) &&
          /^\d+$/.test(x.ParcelNumber.slice(16))
        ),
    ) ||
    r.ParcelNumber !== id ||
    r.ParcelNumberFormatted !== formatted(id) ||
    r.tyYEAR !== year ||
    r.tyYEAR_BILLING !== year ||
    !Number.isFinite(r.BalanceDue) ||
    !Number.isFinite(r.TotalTax) ||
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
  return list
    .filter((x) => x.TaxYear <= r.tyYEAR)
    .map((x) => ({ ...x, panNUMBER: x.YearData.split(',')[1] }))
}
async function acquireParcel({ input, params = {}, tools }) {
  if (
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^\d{2}-\d{2}-\d{2}-\d-\d{3}-\d{3}\.\d{3}$/.test(input.parcel_id) ||
    Object.keys(params).length
  )
    throw Error('Expected only a formatted parcel_id string')
  const id = input.parcel_id.replace(/[.-]/g, '')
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
  const published = JSON.parse(await read('years', root + 'ValidTaxYears'))
  const year = checkYear(published, new Date().getUTCFullYear())
  const current = result(await read('search', root + 'Search', post(id, year)), id, year)
  // A balance opens a payment form with a verification token. The last paid
  // assessment also prints the complete history, including this year's bill.
  let r = current
  if (current.BalanceDue > 0) {
    const previous = checkYear(published, year - 1)
    r = result(await read('prior', root + 'Search', post(id, previous)), id, previous)
    if (
      r.BalanceDue > 0 ||
      r.PIN !== current.PIN ||
      r.Account !== current.Account ||
      r.PhysAddress !== current.PhysAddress ||
      r.FullName !== current.FullName
    )
      throw Error('No safe matching assessment')
  }
  if (!/^[1-9]\d*[A-Z]? .+/.test(r.PhysAddress)) throw Error('Missing numbered property address')
  const html = await read('assessment', summary({ pcliID: r.ParcelInfoID, panNUMBER: r.Account }))
  const links = years(html, r)
  for (const item of links)
    if (item.TaxYear !== r.tyYEAR) {
      await new Promise((resolve) => setTimeout(resolve, 6100))
      await read('year-' + item.TaxYear, summary(item))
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
