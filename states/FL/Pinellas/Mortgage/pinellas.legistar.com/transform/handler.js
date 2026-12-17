import { load } from 'cheerio'

// These county financing instruments put the amount and lender in a note to the recorder.
// Only a stamped original with a matching project on the agenda is usable.
function recordedMortgage(page, title) {
  const text = page.replace(/\s+/g, ' ').trim()
  const stamp = text.match(/^[I1]#:\s*(\d{10})\s+BK:\s*\d+\s+PG:\s*\d+,\s*(\d{2})\/(\d{2})\/(\d{4})\b/i)
  const project = text.match(/\b(?:LEASEHOLD )?MORTGAGE (.{3,100}?) Pinellas County, Florida NOTE TO RECORDER:/i)
  const note = text.match(/THIS INSTRUMENT SECURES A LOAN .*?PAYABLE TO THE ORDER OF (PINELLAS COUNTY, FLORIDA), IN THE ORIGINAL PRINCIPAL AMOUNT OF \$([\d,]+\.\d{2})/i)
  if (!stamp || !note || !project || !/COMPTROLLER PINELLAS COUNTY, FL\b/i.test(text)) {
    throw Error('Expected a stamped Pinellas County mortgage and recorder note')
  }
  const [ , instrument, month, day, year ] = stamp
  if (!instrument.startsWith(year) || !title.toUpperCase().includes(project[1].toUpperCase())) {
    throw Error('Mortgage stamp or project does not match')
  }
  return {
    loan_identifier: '12103:' + instrument,
    recording_date: [year, month, day].join('-'),
    loan_amount: Number(note[2].replace(/,/g, '')),
    lender_name: note[1], mortgage_type: 'LocalAgency',
    borrower_count: null, condominium_rider_indicator: null, end_date: null,
    interest_rate_type: null, lien_priority_type: null, loan_closing_date: null,
    loan_purpose_type: null, loan_term_months: null, mers_mortgage_identification_number: null,
    note_amount: null, note_date: null, note_rate_percent: null, occupancy: null,
    planned_unit_development_rider_indicator: null, prepayment_penalty_indicator: null,
    property_address_as_written: null, trustee_name: null
  }
}

function projectAddress(agenda) {
  // The return address printed above the mortgage title is the preparer's office.
  const matches = [...agenda.matchAll(/\bproject is located at (\d+) ([^,]+?) (Boulevard|Street|Avenue|Road|Drive|Lane|Way|Court)(?: (NE|NW|SE|SW|N|S|E|W))?, ([^,]+), FL (\d{5})\b/gi)]
  if (matches.length !== 1) throw Error('Expected one unambiguous project location in the agenda')
  const [, number, street, suffix, post, city, zip] = matches[0]
  const suffixes = { BOULEVARD:'Blvd', STREET:'St', AVENUE:'Ave', ROAD:'Rd', DRIVE:'Dr', LANE:'Ln', WAY:'Way', COURT:'Ct' }
  return {
    street_number: number, street_name: street.toUpperCase(), street_suffix_type: suffixes[suffix.toUpperCase()],
    street_pre_directional_text: null, street_post_directional_text: post?.toUpperCase() ?? null,
    city_name: city.toUpperCase(), state_code: 'FL', county_name: 'Pinellas', country_code: 'US',
    postal_code: zip, plus_four_postal_code: null, route_number: null, unit_identifier: null
  }
}

export async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const $ = load(await readCapture('agenda'))
  const title = $('#ctl00_ContentPlaceHolder1_lblTitle2').text().replace(/\s+/g, ' ')
  const address = projectAddress($('#ctl00_ContentPlaceHolder1_divText').text().replace(/\s+/g, ' '))
  const request = name => input.captures.captures.find(c => c.name === name)?.request
  const query = request('mortgage')?.multiValueQueryString
  const id = query?.ID?.[0]
  const guid = query?.GUID?.[0]
  const linkPrefix = 'View.ashx?M=F&ID=' + id + '&GUID=' + guid
  const attached = $('#ctl00_ContentPlaceHolder1_lblAttachments2 a').filter((_, a) => {
    const path = $(a).attr('href') || ''
    return path === linkPrefix || path.startsWith(linkPrefix + '&')
  })
  if (!id || id !== input.captures.request_identifier || attached.length !== 1) throw Error('Unmatched mortgage attachment')
  const [page] = ocr(readCaptureBytes('mortgage'), { pages: 1 })
  const loan = recordedMortgage(page, title)
  await writeJson('loan', loan)
  await writeJson('normalized_address', address)
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  }
  await link('loan_has_address', 'loan', 'normalized_address')
  for (const name of ['agenda', 'mortgage']) {
    const stem = 'source_http_request_' + name
    await writeJson(stem, request(name))
    await link('loan_has_source_http_request', 'loan', stem)
    if (name === 'agenda') await link('normalized_address_has_source_http_request', 'normalized_address', stem)
    const document = input.capture_documents?.[name]
    if (document) await link('source_http_request_has_source_document', stem, document)
  }
}
