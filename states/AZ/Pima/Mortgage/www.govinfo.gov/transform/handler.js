export const config = { timeoutMs: 300000 }

function date(text) {
  const months =
    'January February March April May June July August September October November December'.split(
      ' ',
    )
  const [month, day, year] = text.replace(',', '').split(' ')
  const n = months.findIndex((m) => m.toLowerCase() === month.toLowerCase()) + 1
  const iso = [year, String(n).padStart(2, '0'), day.padStart(2, '0')].join('-')
  if (!n || new Date(iso).toISOString().slice(0, 10) !== iso)
    throw Error('Invalid date in court order')
  return iso
}

export async function handler({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const orders = input.captures.captures
  if (orders.length !== 1 || orders[0].type !== 'pdf') throw Error('Expected one court order')
  const { name, request } = orders[0]
  const source =
    /^https:\/\/www\.govinfo\.gov\/content\/pkg\/(USCOURTS-azb-(\d+)_([0-9]{2}-(?:bk|ap)-\d+))\/pdf\/\1-\d+\.pdf$/.exec(
      request.url,
    )
  if (!source) throw Error('Expected GovInfo Arizona bankruptcy court order')
  // Pima's older recordings use docket/page. A later release or assignment has
  // its own recording reference and cannot identify the original loan.
  const pages = ocr(readCaptureBytes(name), { pages: 6 })
  const text = pages.join(' ').replace(/\s+/g, ' ')
  // OCR can place a numbered court margin between the priority and deed title.
  const filings =
    /\b(?:(First|Second|Third|Fourth) (?:\d{1,2} )?)?Deed of Trust(?: and Fixture Filing)? dated ([A-Za-z]+ \d{1,2}, \d{4}) and recorded in the Office of the Pima County Recorder on ([A-Za-z]+ \d{1,2}, \d{4}) at Docket No\. (\d+), Page No\. (\d+)\b/gi
  if (!text.toLowerCase().includes(source[2] + ':' + source[3])) throw Error('Wrong court case')
  const matches = [...text.matchAll(filings)]
  if (matches.length !== 1) throw Error('Expected exactly one Pima deed of trust')
  const [match] = matches
  const [, , , , docket, page] = match
  if (date(match[2]) > date(match[3])) throw Error('Recording precedes deed')
  // Only a situs explicitly attached to this filing can support loan_has_address.
  // Disregard the debtor, counsel, court and notice mailing addresses.
  const after = text.slice(match.index + match[0].length, match.index + match[0].length + 300)
  const situs =
    /^[, ]+(?:which )?(?:encumbers|encumbering|secured by|covering) (?:the )?(?:real )?property (?:located at|commonly known as) ([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|STREET|AVE|AVENUE|BLVD|BOULEVARD|RD|ROAD|DR|DRIVE|LN|LANE|PL|PLACE|CT|COURT|WAY|CIR|CIRCLE|TRL|TRAIL)\.?(?:,? (?:UNIT |APT |SUITE |#)([\w-]+))?, ([A-Z '-]+), (?:AZ|ARIZONA) (\d{5})(?:-(\d{4}))?(?=[,;. ]|$)/i.exec(
      after.toUpperCase(),
    )
  if (
    !situs ||
    /\b(?:N|S|E|W|NE|NW|SE|SW|UNKNOWN|TBD)\b/.test(situs[3]) ||
    /^\s*(?:and |, )?\d+ /i.test(after.slice(situs[0].length))
  )
    throw Error('Court order lacks an unambiguous collateral street for this deed')
  const suffix = {
    ST: 'St',
    STREET: 'St',
    AVE: 'Ave',
    AVENUE: 'Ave',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
    RD: 'Rd',
    ROAD: 'Rd',
    DR: 'Dr',
    DRIVE: 'Dr',
    LN: 'Ln',
    LANE: 'Ln',
    PL: 'Pl',
    PLACE: 'Pl',
    CT: 'Ct',
    COURT: 'Ct',
    WAY: 'Way',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    TRL: 'Trl',
    TRAIL: 'Trl',
  }
  const before = text.slice(Math.max(0, match.index - 450), match.index)
  const note =
    /promissory note dated ([A-Za-z]+ \d{1,2}, \d{4}) in the original principal amount of \$((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?)(?![\d,])[^;]{0,150}; (?:the )?$/i.exec(
      before,
    )
  if (!note || date(note[1]) !== date(match[2])) throw Error('No linked promissory note')
  const principal = Number(note[2].replace(/,/g, ''))
  if (!(principal > 0)) throw Error('Invalid principal')
  const priority = {
    first: 'FirstLien',
    second: 'SecondLien',
    third: 'ThirdLien',
    fourth: 'FourthLien',
  }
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
  await writeJson('normalized_address', {
    county_name: 'Pima',
    state_code: 'AZ',
    country_code: 'US',
    city_name: situs[6],
    street_name: situs[3],
    street_number: situs[1],
    street_pre_directional_text: situs[2] ?? null,
    street_post_directional_text: null,
    street_suffix_type: suffix[situs[4]],
    unit_identifier: situs[5] ?? null,
    route_number: null,
    postal_code: situs[7],
    plus_four_postal_code: situs[8] ?? null,
  })
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_deed', 'loan', 'deed')
  await writeJson('source_http_request', request)
  const doc = input.capture_documents?.[name]
  if (doc) await link('source_http_request_has_source_document', 'source_http_request', doc)
  for (const entity of ['loan', 'deed', 'normalized_address']) {
    await link(entity + '_has_source_http_request', entity, 'source_http_request')
  }
}
