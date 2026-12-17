export const config = { timeoutMs: 300000 }

function isoDate(text) {
  const [month, day, year] = text.replace(',', '').split(' ')
  const m = 'jan feb mar apr may jun jul aug sep oct nov dec'
    .split(' ')
    .indexOf(month.slice(0, 3).toLowerCase())
  const date = new Date(Date.UTC(Number(year), m, Number(day)))
  if (m < 0 || date.getUTCMonth() !== m) throw Error('Invalid document date')
  return date.toISOString().slice(0, 10)
}

function address(row) {
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(row.situs_zip?.trim())
  const direction = (value) => (/^(N|NE|E|SE|S|SW|W|NW)$/.test(value) ? value : null)
  const street = row.situs_street?.trim()
  const city = row.situs_community?.trim() || ''
  const suffix = row.situs_suffix?.trim()
  const known =
    /^(AVE|BLVD|CIR|CT|DR|HWY|LN|LOOP|PKWY|PL|RD|SQ|ST|TER|TRL|WAY|PLZ|PT|VW|WALK|PATH|ROW|CV|RUN|VIS|GLN)$/
  return {
    state_code: 'CA',
    county_name: 'San Diego',
    country_code: 'US',
    city_name: /^[A-Z '\-]+$/.test(city) ? city : null,
    street_number: row.situs_address > 0 ? String(row.situs_address) : null,
    street_name: street && !/\b(?:N|NE|E|SE|S|SW|W|NW)\b/.test(street) ? street : null,
    street_pre_directional_text: direction(row.situs_pre_dir),
    street_post_directional_text: direction(row.situs_post_dir),
    street_suffix_type: known.test(suffix) ? suffix[0] + suffix.slice(1).toLowerCase() : null,
    unit_identifier: row.situs_suite?.trim() || null,
    route_number: null,
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null,
  }
}

export async function handler({
  input,
  readCapture,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  const data = JSON.parse(await readCapture('parcel'))
  const row = data.features?.[0]?.attributes
  const request = (name) => input.captures.captures.find((c) => c.name === name).request
  const where = request('parcel').multiValueQueryString.where[0]
  if (
    !/^\d{10}$/.test(row?.apn) ||
    data.features.length !== 1 ||
    where !== `apn_8='${row.apn.slice(0, 8)}'` ||
    (input.parcel && input.parcel.parcel_identifier !== row.apn)
  )
    throw Error('Ambiguous or mismatched APN')

  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name) {
    const stem = 'source_http_request_' + name.replace(/-/g, '_')
    await writeJson(stem, request(name))
    await link('source_http_request_has_source_document', stem, input.capture_documents[name])
    return stem
  }
  const parcelSource = await source('parcel')
  await writeJson('normalized_address', address(row))
  await link('normalized_address_has_source_http_request', 'normalized_address', parcelSource)

  const exhibit = input.captures.captures.find((c) => /^exhibit-\d{4}-\d{7}$/.test(c.name))
  if (!exhibit || data.exceededTransferLimit) throw Error('Missing exhibit or incomplete APN search')
  const page = ocr(readCaptureBytes(exhibit.name), { pages: 1 })[0].replace(/\s+/g, ' ')
  const apn = /\bAPN:?\s*(\d{3}-\d{3}-\d{2}(?:-\d{2})?)\b/i.exec(page)?.[1].replace(/-/g, '')
  if (!apn || !row.apn.startsWith(apn) || !row.situs_street?.trim())
    throw Error('Exhibit parcel mismatch')

  // Require one continuous recital linking principal, note and deed to the
  // recorder number. A nearby assignment or a proposed lien does not qualify.
  const recital =
    /original principal amount of \$([\d,]+(?:\.\d{2})?)\b.{0,100}?promissory note.{0,80}?dated (?:as of )?([a-z]+ \d{1,2}, \d{4}).{0,70}?secured by an? [^.;]{0,50}?deed of trust.{0,240}?recorded in the official records of San Diego County on ([a-z]+ \d{1,2}, \d{4}) as Instrument No\.?\s*(\d{4}-\d{7})\b/i.exec(
      page,
    )
  if (!recital || 'exhibit-' + recital[4] !== exhibit.name)
    throw Error('Recorded deed of trust not confirmed')
  const amount = Number(recital[1].replace(/,/g, ''))
  if (!Number.isFinite(amount) || amount <= 0) throw Error('Invalid principal')
  const agency =
    /in favor of the Agency/i.test(recital[0]) &&
    /Redevelopment Agency of the City of San Diego/i.test(page)
  await writeJson('loan', {
    loan_identifier: '06073:' + recital[4],
    recording_date: isoDate(recital[3]),
    loan_amount: amount,
    note_date: isoDate(recital[2]),
    note_amount: null,
    lender_name: agency ? 'Redevelopment Agency of the City of San Diego' : null,
    mortgage_type: agency ? 'LocalAgency' : null,
    borrower_count: null,
    end_date: null,
    lien_priority_type: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    note_rate_percent: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    interest_rate_type: null,
    trustee_name: null,
    property_address_as_written: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  })
  await writeJson('parcel', { parcel_identifier: row.apn })
  await writeJson('deed', { deed_type: 'Deed of Trust', instrument_number: recital[4] })
  const exhibitSource = await source(exhibit.name)
  await link('loan_has_deed', 'loan', 'deed')
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('parcel_has_source_http_request', 'parcel', parcelSource)
  await link('loan_has_source_http_request', 'loan', exhibitSource)
  await link('deed_has_source_http_request', 'deed', exhibitSource)
}
