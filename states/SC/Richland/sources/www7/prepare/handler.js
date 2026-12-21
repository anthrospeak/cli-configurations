// Richland's GIS identifies real estate by R + dashed tax map number.
function parcelId(value) {
  const m =
    typeof value === 'string' && /^R?(\d{5})-?(\d{2})-?(\d{2}[A-Z]?)$/.exec(value.trim().toUpperCase())
  if (!m) throw Error('Expected a Richland tax map number as a string')
  return 'R' + m.slice(1).join('-')
}

const clean = (s) => s.trim().toUpperCase().replace(/\s+/g, ' ')
function street(s) {
  const words = {
    STREET: 'ST',
    ROAD: 'RD',
    AVENUE: 'AVE',
    DRIVE: 'DR',
    LANE: 'LN',
    COURT: 'CT',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    TRAIL: 'TRL',
    PLACE: 'PL',
  }
  return clean(s)
    .replace(/\./g, '')
    .replace(/\b[A-Z]+$/, (w) => words[w] || w)
}
async function acquireParcel({ input, tools }) {
  if (!input || Object.keys(input).length !== 1 || !Object.hasOwn(input, 'parcel_id'))
    throw Error('Expected only parcel_id')
  const id = parcelId(input.parcel_id)
  // The public search requires one tax year. Retain only the printable view,
  // which contains the assessment and charges without the payment form.
  const base = 'https://www7.richlandcountysc.gov/TreasurerTaxInfoPayment/Main'
  const home = await tools.http.get(base)
  const token = tools.cheerio
    .load(home.text())('input[name="__RequestVerificationToken"]')
    .first()
    .attr('value')
  if (home.status !== 200 || !token) throw Error('Treasurer lookup unavailable')
  async function post(handler, body) {
    const r = await tools.http.request({
      method: 'POST',
      url: base + '?handler=' + handler,
      headers: { 'content-type': 'application/x-www-form-urlencoded', RequestVerificationToken: token },
      body,
    })
    if (r.status !== 200) throw Error('Treasurer ' + handler + ' HTTP ' + r.status)
    return r
  }
  // Search the full range of historical years accepted by the real estate form.
  const start = 1900
  const end = new Date().getUTCFullYear()
  let site
  let saved = 0
  for (let year = end; year >= start; year--) {
    const result = (
      await post(
        'Search',
        'TaxInquiryType=RealEstate&GroupCActive=true&TaxYear=' + year + '&TaxMapNumber=' + id.slice(1),
      )
    ).json()
    if (!result.success || !result.html) throw Error('Tax lookup failed for ' + year)
    const page = tools.cheerio.load(result.html)
    if (page('.alert').text().includes('No real estate property records were found')) continue
    const buttons = page('[data-method="GetRealEstate"][data-notice]')
    if (!buttons.length) throw Error('Unexpected real estate results for ' + year)
    const notices = new Set()
    buttons.each((_, el) => {
      const b = page(el),
        n = b.attr('data-notice')
      if (
        !/^R-\d{4}-\d+$/.test(n) ||
        n.slice(2, 6) !== String(year) ||
        parcelId(b.closest('.card').find('h5').text()) !== id
      )
        throw Error('Mismatched notice for ' + year)
      notices.add(n)
    })
    for (const n of notices) {
      const receipt = await post(
        'GetRealEstate',
        'noticeNumber=' + n + '&viewType=_PrintRealEstateReceipt&year=' + year,
      )
      if (
        !receipt.text().includes('Real Estate Property Tax Receipt') ||
        /RequestVerificationToken|<form\b/i.test(receipt.text())
      )
        throw Error('Unexpected printable receipt')
      const doc = tools.cheerio.load(receipt.text())
      const value = (label) => {
        const field = doc('strong').filter((_, el) => doc(el).text().trim() === label)
        if (field.length !== 1) throw Error('Missing or ambiguous receipt field ' + label)
        return field.parent().next().text().trim()
      }
      const location = street(value('Location'))
      if (
        value('Tax Map #') !== id.slice(1) ||
        value('Tax Year') !== String(year) ||
        value('Notice #') !== n ||
        !/^0*[1-9]\d*[A-Z]? [A-Z0-9]/.test(location) ||
        /\b(UNKNOWN|UNASSIGNED|UNAVAILABLE|NONE|NULL|TBD|VACANT|NO ADDRESS|N\/A|NOT AVAILABLE)\b/.test(location) ||
        (site && site !== location)
      )
        throw Error('Missing or conflicting receipt identity or situs')
      site = location
      await tools.capture.save('bill-' + n.toLowerCase(), receipt)
      saved++
    }
  }
  if (!saved) throw Error('No real estate bills')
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
