export const config = { timeoutMs: 300000 }

function date(text) {
  const months =
    'January February March April May June July August September October November December'.split(' ')
  const [month, day, year] = text.replace(',', '').split(' ')
  const n = months.findIndex((m) => m.toLowerCase() === month.toLowerCase()) + 1
  const iso = [year, String(n).padStart(2, '0'), day.padStart(2, '0')].join('-')
  if (!n || new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid date in court order')
  return iso
}

export async function handler({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const orders = input.captures.captures.filter((c) => /^order-\d+-\d+$/.test(c.name))
  if (orders.length !== 1) throw Error('Expected one court order')
  const { name, request } = orders[0]
  if (!request.url.startsWith('https://www.govinfo.gov/content/pkg/USCOURTS-azb-')) {
    throw Error('Expected GovInfo Arizona bankruptcy court order')
  }
  const [, docket, page] = name.split('-')
  // Pima's older recordings use docket/page. A later release or assignment has
  // its own recording reference and cannot identify the original loan.
  const pages = ocr(readCaptureBytes(name), { pages: 6 })
  const text = pages.join(' ').replace(/\s+/g, ' ')
  // OCR can place a numbered court margin between the priority and deed title.
  const filings =
    /\b(?:(First|Second|Third|Fourth) (?:\d{1,2} )?)?Deed of Trust(?: and Fixture Filing)? dated ([A-Za-z]+ \d{1,2}, \d{4}) and recorded in the Office of the Pima County Recorder on ([A-Za-z]+ \d{1,2}, \d{4}) at Docket No\. (\d+), Page No\. (\d+)\b/gi
  const match = [...text.matchAll(filings)].find((m) => m[4] === docket && m[5] === page)
  if (!match) throw Error('Court order does not confirm the requested Pima deed of trust')
  const before = text.slice(Math.max(0, match.index - 450), match.index)
  const note =
    /promissory note dated ([A-Za-z]+ \d{1,2}, \d{4}) in the original principal amount of \$([\d,]+(?:\.\d{2})?)[^;]{0,150}; (?:the )?$/i.exec(
      before,
    )
  if (!note || date(note[1]) !== date(match[2])) throw Error('No linked promissory note')
  const principal = Number(note[2].replace(/,/g, ''))
  if (!(principal > 0)) throw Error('Invalid principal')
  const priority = { first: 'FirstLien', second: 'SecondLien', third: 'ThirdLien', fourth: 'FourthLien' }
  await writeJson('loan', {
    loan_identifier: '04019:' + docket + '/' + page,
    recording_date: date(match[3]),
    lien_priority_type: priority[match[1]?.toLowerCase()] ?? null,
    note_date: date(note[1]),
    loan_amount: principal,
    note_amount: principal,
    borrower_count: null,
    end_date: null,
    interest_rate_type: null,
    lender_name: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    loan_term_months: null,
    mers_mortgage_identification_number: null,
    mortgage_type: null,
    note_rate_percent: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    property_address_as_written: null,
    trustee_name: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  })
  await writeJson('deed', { deed_type: 'Deed of Trust', book: docket, page })
  // The recording jurisdiction is known. The debtor's address is not collateral.
  await writeJson('normalized_address', {
    county_name: 'Pima',
    state_code: 'AZ',
    country_code: 'US',
    city_name: null,
    street_name: null,
    street_number: null,
    street_pre_directional_text: null,
    street_post_directional_text: null,
    street_suffix_type: null,
    unit_identifier: null,
    route_number: null,
    postal_code: null,
    plus_four_postal_code: null,
  })
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_deed', 'loan', 'deed')
  await writeJson('source_http_request', request)
  const doc = input.capture_documents?.[name]
  if (doc) await link('source_http_request_has_source_document', 'source_http_request', doc)
  for (const entity of ['loan', 'deed', 'normalized_address']) {
    await link(entity + '_has_source_http_request', entity, 'source_http_request')
  }
}
