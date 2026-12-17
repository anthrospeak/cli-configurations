export const config = { timeoutMs: 500000 }

export async function handler({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const capture = input.captures.captures[0]
  const match = /^deed-(\d{11})-page-(\d+)$/.exec(capture.name)
  if (!match || !/^https:\/\/www\.fec\.gov\/files\/legal\/murs\/\d+\.pdf$/.test(capture.request.url)) {
    throw Error('Expected an identified public exhibit')
  }
  const [, instrument, number] = match
  const page = Number(number)
  const pages = ocr(await readCaptureBytes(capture.name), { pages: page, engines: true })
  const scans = Object.values(pages[page - 1] ?? {}).map((text) => text.replace(/\s+/g, ' '))
  const deed = scans.find(
    (text) =>
      /\bDEED OF TRUST\b/i.test(text) &&
      /County of San Bernardino\b/i.test(text) &&
      /\bDoc\s*No\.?\s*(\d{11})\b/i.exec(text)?.[1] === instrument,
  )
  if (!deed) throw Error('The cited page does not verify a matching San Bernardino deed of trust')

  const stamp = /\bDoc\s*No\.?\s*\d{11}.{0,65}?\d{1,2}:\d{2}\s*[ap]m\s*(\d\d)\/(\d\d)\/(\d\d)\b/i.exec(
    deed,
  )
  if (!stamp || instrument.slice(2, 4) !== stamp[3])
    throw Error('Missing or inconsistent recording date')
  const trustee = /([A-Z][A-Z ]{2,69}), a California corporation, herein called Trustee/.exec(deed)
  const lender =
    /herein called Trustee and the Beneficiary, ([^,]{2,100}), a California Corporation, herein called Lender/i.exec(
      deed,
    )
  const principal = /principal sum of U\.S\.\s*\$[_ ]*([\d,]+\.\d\d)\b/i.exec(deed)
  const recordingDate = instrument.slice(0, 4) + '-' + stamp[1] + '-' + stamp[2]
  await writeJson('loan', {
    loan_identifier: '06071:' + instrument,
    recording_date: recordingDate,
    lender_name: lender?.[1].trim() ?? null,
    trustee_name: trustee?.[1].trim() ?? null,
    loan_amount: principal ? Number(principal[1].replace(/,/g, '')) : null,
    borrower_count: null,
    end_date: null,
    lien_priority_type: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    mortgage_type: null,
    note_amount: null,
    note_date: null,
    note_rate_percent: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    interest_rate_type: null,
    property_address_as_written: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  })
  // Do not use the recording return address or the address of a party. OCR
  // of these archival scans can disagree even on duplicate exhibit pages.
  const towns = scans.map((text) =>
    /which has the address of [^,]+, ([A-Z '-]+), CA (\d{5})\b/i.exec(text),
  )
  const sameTown =
    towns.length > 1 && towns.every((t) => t && t[1] === towns[0][1] && t[2] === towns[0][2])
  await writeJson('normalized_address', {
    county_name: 'San Bernardino',
    state_code: 'CA',
    country_code: 'US',
    city_name: sameTown ? towns[0][1].toUpperCase() : null,
    postal_code: sameTown ? towns[0][2] : null,
    street_number: null,
    street_name: null,
    street_suffix_type: null,
    street_pre_directional_text: null,
    street_post_directional_text: null,
    unit_identifier: null,
    route_number: null,
    plus_four_postal_code: null,
  })
  await writeJson('deed', { instrument_number: instrument, deed_type: 'Deed of Trust' })
  await writeJson('source_http_request', capture.request)
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_deed', 'loan', 'deed')
  await link('loan_has_source_http_request', 'loan', 'source_http_request')
  await link('deed_has_source_http_request', 'deed', 'source_http_request')
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[capture.name],
  )
}
