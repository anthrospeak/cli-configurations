export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const request = input.captures.captures.find(c => c.name === 'instrument')?.request
  const query = request?.multiValueQueryString
  const result = JSON.parse(await readCapture('instrument'))
  const row = result?.SearchResults?.[0]
  const id = String(row?.PrimaryDocNumber)
  if (result?.SearchResults?.length !== 1 || Number(result.ResultCount) !== 1 || !/^\d+$/.test(id) ||
      query?.DocNumberFrom?.[0] !== id || query?.DocNumberTo?.[0] !== id) {
    throw Error('Recorder instrument mismatch')
  }
  const codes = row.FilingCode.split(/<br\s*\/?>/i).map(s => s.trim().toUpperCase())
  const trust = codes.some(c => c === 'DEED OF TRUST' || c === 'CONSTRUCTION DEED OF TRUST')
  if (!trust && !codes.includes('MORTGAGE')) throw Error('Not a mortgage or trust deed')
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(row.DocumentDate)
  if (!date) throw Error('Invalid recording date')

  // The index does not establish a loan amount or the roles of named parties.
  await writeJson('loan', {
    loan_identifier: '06067:' + id,
    recording_date: [date[3], date[1].padStart(2, '0'), date[2].padStart(2, '0')].join('-'),
    borrower_count: null, end_date: null, lien_priority_type: null, loan_amount: null,
    loan_closing_date: null, loan_purpose_type: null, lender_name: null, mortgage_type: null,
    note_amount: null, note_date: null, note_rate_percent: null, occupancy: null,
    prepayment_penalty_indicator: null, mers_mortgage_identification_number: null,
    loan_term_months: null, interest_rate_type: null, trustee_name: null,
    property_address_as_written: null, condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  })
  await writeJson('deed', {
    instrument_number: id, deed_type: trust ? 'Deed of Trust' : 'Mortgage',
    ...(row.BookNumber?.trim() ? { book: row.BookNumber.trim() } : {}),
  })
  // Only the recording jurisdiction is known. There is no parcel or street match.
  await writeJson('normalized_address', {
    country_code: 'US', state_code: 'CA', county_name: 'Sacramento', city_name: null,
    street_name: null, street_number: null, street_suffix_type: null, unit_identifier: null,
    street_pre_directional_text: null, street_post_directional_text: null,
    plus_four_postal_code: null, postal_code: null, route_number: null,
  })
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + type, from, to })
  await link('loan_has_deed', 'loan', 'deed')
  await link('loan_has_address', 'loan', 'normalized_address')
  await writeJson('source_http_request', request)
  await link('loan_has_source_http_request', 'loan', 'source_http_request')
  await link('deed_has_source_http_request', 'deed', 'source_http_request')
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.instrument)
}
