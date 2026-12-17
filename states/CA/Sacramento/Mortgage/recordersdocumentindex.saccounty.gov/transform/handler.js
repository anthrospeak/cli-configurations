export const config = { timeoutMs: 300000 }

function clean(value) {
  return String(value ?? '').trim() || null
}

function address(line, city, postal, unit) {
  const tokens = String(line ?? '').trim().toUpperCase().split(/\s+/)
  const number = /^\d+[A-Z]?$/.test(tokens[0]) ? tokens.shift() : null
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = tokens.length > 1 && direction.test(tokens.at(-1)) ? tokens.pop() : null
  const suffixes = 'St Ave Rd Blvd Way Dr Pl Ct Ln Cir Hwy Pkwy Ter Loop Trl Sq Aly Expy Plz Mall Walk Path'.split(' ')
  const suffix = tokens.length > 1 ? suffixes.find(s => s.toUpperCase() === tokens.at(-1)) : null
  if (suffix) tokens.pop()
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null
  const zip = clean(postal)?.match(/^(\d{5})(?:-?(\d{4}))?$/)
  const town = clean(city)?.toUpperCase()
  return {
    street_number: number, street_pre_directional_text: pre, street_post_directional_text: post,
    street_name: tokens.some(s => direction.test(s)) ? null : clean(tokens.join(' ')),
    street_suffix_type: suffix ?? null, route_number: null, unit_identifier: clean(unit),
    city_name: town && /^[A-Z '-]+$/.test(town) ? town : null,
    county_name: 'Sacramento', state_code: 'CA', country_code: 'US',
    postal_code: zip?.[1] ?? null, plus_four_postal_code: zip?.[2] ?? null,
  }
}

// The assessor's grant deed is not the mortgage. Require the notice to
// independently name this instrument, APN and situs in one unambiguous block.
function verifyNotice(page, id, parcel, recorded, names) {
  const text = page.toUpperCase().replace(/\s+/g, ' ').replace(/- /g, '-')
  // The newspaper separates legal notices with a publication ID. Also
  // stop at a new trustee heading in case OCR missed the publication ID.
  const notices = text.split(/\bSC\s*-?\s*\d{6,8}\s*#|\bPPP\s*#\s*\d{2}-\d{5,8}\b/)
  const matches = notices.filter(chunk => chunk.includes(id))
  if (matches.length !== 1) throw Error('Missing or ambiguous recorded instrument in notice')
  const offset = matches[0].indexOf(id)
  const heading = /\bNOTICE OF TRUSTEE(?:['’]?S)? SALE\b/g
  const prior = [...matches[0].slice(0, offset).matchAll(heading)]
  if (prior.length > 1 || offset > 2600) throw Error('Ambiguous trustee notice boundary')
  const rest = matches[0].slice(offset).split(heading)[0]
  const block = matches[0].slice(0, offset) + rest
  const collateral = rest.match(/STREET ADDRESS (?:OR|AND) OTHER COMMON DESIGNATION[^:]{0,160}:\s*([^;]{1,160})/)?.[1]
  if (!collateral) throw Error('Missing collateral address in trustee notice')
  const apns = new Set((block.match(/\b\d{3}-\d{4}-\d{3}-\d{4}\b/g) ?? []).map(n => n.replace(/-/g, '')))
  const instruments = block.match(/\b(?:19|20)\d{10}\b/g) ?? []
  const street = clean(parcel.SitusAddress1)?.toUpperCase()
  const zip = clean(parcel.SitusZip)?.slice(0, 5)
  if (apns.size !== 1 || !apns.has(parcel.APN) || instruments.length !== 1 || instruments[0] !== id ||
      !street || !collateral.startsWith(street) || !zip || !collateral.includes(zip) || !block.includes('DEED OF TRUST'))
    throw Error('Trustee notice does not uniquely match the deed, APN and assessor situs')
  const [year, month, day] = recorded.split('-').map(Number)
  const months = 'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split(' ')
  const dates = [month + '/' + day + '/' + year, recorded.slice(5, 7) + '/' + recorded.slice(8) + '/' + year,
    months[month - 1] + ' ' + day + ', ' + year]
  const before = block.slice(Math.max(0, offset - 100), offset).replace(/RECORDED ON /g, 'RECORDED ')
  if (!dates.some(date => before.includes('RECORDED ' + date))) throw Error('Notice recording date mismatch')

  // Use only appointments tied to this recording, not a sale contact or a
  // party listed without a role. The trustee can change after origination.
  const prefix = block.slice(0, offset)
  const appointment = prefix.slice(0, prefix.lastIndexOf('RECORDED')).trim()
  const labeled = /\bDULY APPOINTED TRUSTEE:\s*([A-Z0-9][A-Z0-9 &.,'-]{1,100}?)(?: DEED OF TRUST)?$/
  const inline = /(?:\. |\b[AP]\.?M\.?, )([A-Z][A-Z0-9 &,'-]{1,90} (?:LLC|INC\.?|CORPORATION)),? AS (?:THE )?DULY APPOINTED TRUSTEE,? UNDER AND PURSUANT .{1,180}$/
  const trustee = (appointment.match(labeled) ?? appointment.match(inline))?.[1] ?? null

  // A grantee can be a nominee. Require the notice to identify the same
  // company directly as beneficiary of the secured obligations.
  const beneficiary = rest.slice(0, 1000).match(/\bTO SECURE OBLIGATIONS IN FAVOR OF ([A-Z][A-Z0-9 &.,'-]{1,90}? (?:LP|LLC|INC\.?|CORPORATION)), A [A-Z ]{1,60},? AS BENEFICIARY\b/)?.[1]
  const canonical = name => name.toUpperCase().replace(/[.,]/g, '').replace(/\s+/g, ' ').trim()
  const grantees = String(names ?? '').split(/<br\s*\/?>/i)
    .map(name => name.trim().match(/^\(E\)\s*(.+)$/i)?.[1]).filter(Boolean)
  const lender = beneficiary && grantees.some(name => canonical(name) === canonical(beneficiary)) ? beneficiary : null
  return { trustee, lender }
}

export async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship }) {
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

  const recorded = [date[3], date[1].padStart(2, '0'), date[2].padStart(2, '0')].join('-')
  const captures = input.captures.captures
  if (!captures.some(c => c.name === 'parcel')) throw Error('Parcel matching requires parcel_id and notice_url during fetch')
  const parcel = JSON.parse(await readCapture('parcel'))
  const assessor = captures.find(c => c.name === 'parcel')?.request
  const notice = captures.find(c => /^notice-[1-9]\d?$/.test(c.name))
  if (!/^\d{14}$/.test(parcel.APN) ||
      assessor?.url !== 'https://assessorparcelviewer.saccounty.gov/GISWebService/api/gisapps/parcels/public/' + parcel.APN ||
      (input.parcel && input.parcel.parcel_identifier !== parcel.APN) ||
      !notice?.request.url.startsWith('https://www.dailyrecorder.news/LegalNotices/SAC-'))
    throw Error('Missing or mismatched Sacramento parcel evidence')
  const page = Number(notice.name.slice(7))
  const text = ocr(readCaptureBytes(notice.name), { pages: page })[page - 1]
  if (!text) throw Error('Missing trustee notice page')
  const { trustee, lender } = verifyNotice(text, id, parcel, recorded, row.Names)

  // The sale estimate includes unpaid debt and charges. It is not original principal.
  await writeJson('loan', {
    loan_identifier: '06067:' + id,
    recording_date: recorded,
    borrower_count: null, end_date: null, lien_priority_type: null, loan_amount: null,
    loan_closing_date: null, loan_purpose_type: null, lender_name: lender, mortgage_type: null,
    note_amount: null, note_date: null, note_rate_percent: null, occupancy: null,
    prepayment_penalty_indicator: null, mers_mortgage_identification_number: null,
    loan_term_months: null, interest_rate_type: null, trustee_name: trustee,
    property_address_as_written: null, condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  })
  await writeJson('deed', {
    instrument_number: id, deed_type: trust ? 'Deed of Trust' : 'Mortgage',
    ...(row.BookNumber?.trim() ? { book: row.BookNumber.trim() } : {}),
  })
  const site = address(parcel.SitusAddress1, parcel.City, parcel.SitusZip, parcel.Unit)
  if (!site.street_name || !site.street_number) throw Error('Incomplete Sacramento situs')
  await writeJson('normalized_address', site)
  if (!input.parcel) await writeJson('parcel', { parcel_identifier: parcel.APN })
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('loan_has_deed', 'loan', 'deed')
  await link('loan_has_address', 'loan', 'normalized_address')
  for (const [name, source, entities] of [
    ['instrument', request, ['loan', 'deed']],
    ['parcel', assessor, ['parcel', 'normalized_address']],
    [notice.name, notice.request, ['loan', 'parcel']],
  ]) {
    const key = 'source_http_request_' + name.replace('-', '_')
    await writeJson(key, source)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    for (const entity of entities) await link(entity + '_has_source_http_request', entity, key)
  }
}
