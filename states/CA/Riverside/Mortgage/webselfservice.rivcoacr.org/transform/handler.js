import * as cheerio from 'cheerio'

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const $ = cheerio.load(await readCapture('instrument'))
  const type = $('#documentIndexingInformation > ul li.ui-li-static').first().text().trim()
  const cells = $('#documentPresentation td')
  const number = /Document Number:\s*(\d{4}-\d{7})\s*$/.exec(cells.eq(0).text())?.[1]
  const date = /Recording Date:\s*(\d\d)\/(\d\d)\/(\d{4})/.exec(cells.eq(1).text())
  if (type !== 'DEED OF TRUST' || !number || !date) throw Error('Unrecognized trust deed index entry')

  await writeJson('loan', {
    loan_identifier: '06065:' + number,
    recording_date: date[3] + '-' + date[1] + '-' + date[2],
    borrower_count: null,
    end_date: null,
    lien_priority_type: null,
    loan_amount: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    lender_name: null,
    mortgage_type: null,
    note_amount: null,
    note_date: null,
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
  await writeJson('deed', { instrument_number: number, deed_type: 'Deed of Trust' })
  // Only the recording jurisdiction is available in this free index.
  // Do not infer a street, APN or lender from the names of indexed parties.
  await writeJson('normalized_address', {
    county_name: 'Riverside',
    state_code: 'CA',
    country_code: 'US',
    city_name: null,
    street_number: null,
    street_name: null,
    street_suffix_type: null,
    route_number: null,
    street_pre_directional_text: null,
    street_post_directional_text: null,
    unit_identifier: null,
    postal_code: null,
    plus_four_postal_code: null,
  })
  await writeJson('source_http_request', input.source_http_request)
  const link = (type, from, to) => writeRelationship({ type, name: type, from, to })
  if (input.capture_documents) {
    await link(
      'source_http_request_has_source_document',
      'source_http_request',
      input.capture_documents.instrument,
    )
  }
  await link('loan_has_deed', 'loan', 'deed')
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_source_http_request', 'loan', 'source_http_request')
  await link('deed_has_source_http_request', 'deed', 'source_http_request')
}
