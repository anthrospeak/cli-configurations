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
export async function fetch({ input, tools }) {
  const ids = [
    input.parcel_id,
    input.parcel?.parcel_identifier,
    input.parcel?.parcel_id,
    input.request_identifier,
    input.property_seed?.parcel_id,
    input.parcel?.request_identifier,
  ]
    .filter((x) => x != null)
    .map(parcelId)
  if (
    new Set(ids).size !== 1 ||
    (input.county && !/^Richland( County)?$/i.test(input.county)) ||
    (input.state_code && input.state_code !== 'SC')
  )
    throw Error('Missing or conflicting parcel')
  const id = ids[0]
  const gis = await tools.http.get('https://richlandmaps.com/apps/api/GetParcelData.php?taxId=' + id)
  if (gis.status !== 200) throw Error('Richland GIS HTTP ' + gis.status)
  const $ = tools.cheerio.load(gis.text(), { xmlMode: true })
  const field = (k) =>
    $('Parcel > ' + k)
      .text()
      .trim()
  const site = street(field('Address'))
  if (field('TMS') !== id || field('OptedOut') !== '0' || !site || !field('Address_Nu'))
    throw Error('Missing, restricted or mismatched parcel')
  const slug = clean(field('Zillow_Addr')).match(/^(\d+[A-Z]?)-(.+?)-([A-Z '\-]+)-SC-(\d{5})$/)
  if (!slug || street(slug[1] + ' ' + slug[2]) !== site) throw Error('GIS situs mismatch')
  // Check both the normalized and legacy full-address seed formats.
  for (const seed of [input.normalized_address, input.address, input.unnormalized_address]) {
    if (!seed) continue
    if (
      seed.unit_identifier ||
      (seed.state_code && clean(seed.state_code) !== 'SC') ||
      (seed.county_jurisdiction && !/^RICHLAND( COUNTY)?$/.test(clean(seed.county_jurisdiction))) ||
      (seed.city_name && clean(seed.city_name) !== slug[3]) ||
      (seed.postal_code && String(seed.postal_code) !== slug[4])
    )
      throw Error('Conflicting seed locality or unit')
    if (seed.street_number != null && String(seed.street_number) !== slug[1])
      throw Error('Conflicting seed house number')
    if (
      seed.street_name &&
      street(
        [
          slug[1],
          seed.street_pre_directional_text,
          seed.street_name,
          seed.street_suffix_type,
          seed.street_post_directional_text,
        ]
          .filter(Boolean)
          .join(' '),
      ) !== site
    )
      throw Error('Conflicting seed street')
    const full = typeof seed === 'string' ? seed : seed.full_address
    if (full) {
      let line = clean(full.replace(/,/g, ' '))
        .replace(/ SOUTH CAROLINA\b/, ' SC')
        .replace(/ \d{5}-\d{4}$/, (m) => m.slice(0, 6))
      for (const part of [slug[4], 'SC', slug[3]])
        if (line.endsWith(' ' + part)) line = line.slice(0, -part.length - 1)
      if (street(line) !== site) throw Error('Conflicting full address')
    }
  }
  await tools.capture.save('parcel', gis)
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
  const latest = new Date().getUTCFullYear()
  const start = input.start_year ?? 1990,
    end = input.end_year ?? latest
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1900 || end > latest || start > end)
    throw Error('Invalid assessment years')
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
      await tools.capture.save('bill-' + n.toLowerCase(), receipt)
      saved++
    }
  }
  if (!saved) throw Error('No real estate bills')
}
