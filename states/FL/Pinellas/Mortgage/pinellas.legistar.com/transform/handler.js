import { load } from 'cheerio'

const clean = value => value.replace(/\s+/g, ' ').trim()
const money = value => Number(value.replace(/,/g, ''))

// Only the mortgage itself can supply an instrument via its clerk stamp.
// Later subordination agreements must explicitly name the original recording.
function recordedLoan(pages) {
  const front = clean(pages.slice(0, 2).join(' '))
  const stamp = front.match(/^[I1]#:\s*(\d{10})\s+BK:\s*\d+\s+PG:\s*\d+,\s*(\d{2})\/(\d{2})\/(\d{4})\b/i)
  if (!/PINELLAS COUNTY, a political subdivision of the State of Florida/i.test(front)) {
    throw Error('Missing Pinellas County party')
  }
  if (/SUBORDINATION (?:AND INTERCREDITOR )?AGREEMENT/i.test(front)) {
    const county = front.match(/Mortgage from Borrower to the County dated [A-Za-z]+ \d+, \d{4} and recorded as Instrument No\. (\d{10}) of the Records .{0,12}County Mortgage/i)
    const sum = front.match(/the County funded under the Program .{0,120}?\(\$([\d,.]+)\) .{0,12}County Loan/i)
    if (county && sum && stamp && county[1] !== stamp[1]) {
      return { instrument: county[1], amount: money(sum[1]), recorded: null }
    }
    const recitals = clean(pages.slice(0, 5).join(' '))
    const junior = recitals.match(/Junior Security Instrument.{0,5} means that certain Leasehold Mortgage, Pinellas County .{1,210}for the benefit of Junior Lender, and recorded in the Official Records of Pinellas County on ([A-Za-z]+) (\d{1,2}), (\d{4}) as Instrument No\. (\d{10})/i)
    const principal = recitals.match(/Junior Lender is making a loan .{0,80}original principal amount of \$([\d,]+(?:\.\d{2})?), which Junior Loan/i)
    if (junior && principal && /State of Florida .{0,5}Junior Lender/i.test(front)) {
      const [, name, day, year, instrument] = junior
      const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(name.slice(0,3).toUpperCase()) + 1
      if (!month || !instrument.startsWith(year) || instrument === stamp?.[1]) throw Error('Invalid junior mortgage reference')
      return { instrument, amount: money(principal[1]), recorded: [year, String(month).padStart(2,'0'), day.padStart(2,'0')].join('-') }
    }
    throw Error('No recorded county mortgage reference')
  }
  const principal = front.match(/Borrower is indebted to Lender in the principal sum of [^$]{0,140}\$([\d,]+\.\d{2})/i)
  if (!stamp || !stamp[1].startsWith(stamp[4]) || !principal ||
      !/COMPTROLLER PINELLAS COUNTY, FL/i.test(front) ||
      !/(?:THIS|THE) (?:LEASEHOLD )?MORTGAGE is made/i.test(front) ||
      !/State of Florida,? \(herein Lender\)/i.test(front)) {
    throw Error('Expected stamped county mortgage with stated principal')
  }
  return { stamp: front.match(/BK:\s*(\d+)\s+PG:\s*(\d+)/i), instrument: stamp[1], amount: money(principal[1]), recorded: [stamp[4],stamp[2],stamp[3]].join('-') }
}

function noteDate(value) {
  if (!value) return null
  const date = value.replace(/^(\d+)(?:st|nd|rd|th)? day of (\w+), (\d{4})$/i, '$2 $1, $3')
  const match = /^(\w+) (\d{1,2}), (\d{4})$/.exec(date)
  if (!match) return null
  const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(match[1].slice(0,3).toUpperCase()) + 1
  const iso = [match[3], String(month).padStart(2,'0'), match[2].padStart(2,'0')].join('-')
  return month && Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().startsWith(iso) ? iso : null
}

// Restrict terms to the County's own note. Other exhibits discuss several different loans.
function terms(pages, loan, stamp) {
  const front = clean(pages.slice(0, 3).join(' '))
  if (!stamp) {
    const county = front.match(/Promissory Note dated (\w+ \d+, \d{4}), made by Borrower to the County .{0,10}County Note/i)
    if (county) loan.note_date = noteDate(county[1])
    if (county || /which Junior Loan is evidenced by a certain note .{0,75}made by Borrower to Junior Lender/i.test(front)) {
      loan.note_amount = loan.loan_amount
    }
    loan.property_address_as_written = clean(pages.join(' ')).match(/Property Address:\s*(\d+ .{1,135}?, Florida \d{5})\b/i)?.[1] || null
    return front.match(/(?:acknowledged by |[A-Z]\. )([\w &.'-]{2,75}, LLC), a Florida limited liability company \([“"]Borrower[”"]\)/i)?.[1]
  }
  const borrower = front.match(/Mortgage is made as of the (.{1,38}?\d{4}), between (.{1,85}?, (?:LLLP|LLC|Ltd\.?))(?=,? (?:whose|a ))/i)
  const written = front.match(/which has (?:an|the following) address of (\d+ .{1,115}?, FL \d{5})\b/i)
  if (written) loan.property_address_as_written = written[1].replace(/(\d)["”](?= (?:St\.?|Street) )/i, '$1th')
  if (/Promissory Note of even date \(herein Note\)/i.test(front)) {
    loan.note_date = noteDate(borrower?.[1])
    loan.note_amount = loan.loan_amount
  }
  const text = clean(pages.join(' '))
  const header = text.match(/Closing Date: (.{1,40}?\d{4})\.? [({]?\$([\d,]+\.\d{2})\)? 1\. Intent\. .{0,15}Promissory Note/i)
  if (header && loan.note_date && money(header[2]) === loan.loan_amount && noteDate(header[1]) === loan.note_date) {
    const note = text.slice(header.index, header.index + 9500)
    loan.loan_closing_date = loan.note_date
    const due = note.match(/Note is due and payable,? on or before (\w+ \d+, \d{4})/i)
    const term = note.match(/forgiven.{0,72}?\((\d+)\) years from the date of this Note/i)
    const deferral = note.match(/deferred for \w+ \((\d+)\) years from the date of this Agreement/i)
    const repayment = note.match(/loan amount of \$([\d,]+\.\d{2}) with an interest thereon of ([\d.]+)% per annum for a period of (\d+) years/i)
    const fixed = note.match(/Interest on outstanding principal will accrue at the fixed rate of ([\d.]+)%/i)
    if (fixed) {
      loan.interest_rate_type = 'Fixed'
      loan.note_rate_percent = Number(fixed[1])
    }
    if (term) {
      loan.loan_term_months = Number(term[1]) * 12
      // A discretionary forgiveness date is not necessarily a contractual maturity.
      if (/deferred until maturity which is \w+ \(\d+\) years from the date of this Mortgage/i.test(front)) {
        loan.end_date = (Number(loan.note_date.slice(0,4)) + Number(term[1])) + loan.note_date.slice(4)
      }
    }
    if (repayment && money(repayment[1]) === loan.loan_amount && deferral) {
      loan.note_rate_percent = Number(repayment[2])
      loan.interest_rate_type = 'Fixed'
      loan.loan_term_months = (Number(deferral[1]) + Number(repayment[3])) * 12
    }
    if (due) loan.end_date = noteDate(due[1])
    if (/prepay (?:this Note at any time without penalty|at any ?time, all or any part of the principal amount of the Note without payment of penalties)/i.test(note)) {
      loan.prepayment_penalty_indicator = false
    }
  }
  return borrower?.[2]
}

function situs($) {

  // Situs is separate from the owner's mailing address. Keep the line break before the city.
  const lines = $('#site_address').html()?.split(/<br\s*\/?>/i) ?? []
  const city = lines[1]?.trim().toUpperCase().match(/^(.+?),\s*FL\s+(\d{5})(?:-(\d{4}))?$/)
  const [street, unit] = (lines[0] ?? '').trim().toUpperCase().split(/\s*#\s*/)
  if (!city || !street || /[<>]/.test(street)) throw Error('Missing or unrecognized Pinellas situs address')
  const parts = street.trim().split(/\s+/)
  const number = /^\d+[A-Z]?$/.test(parts[0]) ? parts.shift() : null
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = parts.length > 1 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const suffixes = ['Ave','Blvd','Cir','Ct','Dr','Hwy','Ln','Pkwy','Pl','Rd','St','Ter','Trl','Way']
  const suffix = parts.length > 1 && suffixes.find(s => s.toUpperCase() === parts[parts.length - 1])
  if (suffix) parts.pop()
  return {
    city_name: city[1], county_name: 'Pinellas', country_code: 'US', state_code: 'FL',
    postal_code: city[2], plus_four_postal_code: city[3] || null,
    street_number: number, street_name: parts.join(' '), street_suffix_type: suffix || null,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: unit || null, route_number: null
  }
}

// Prefer explicit parcel numbers. A site may be renumbered after construction.
// For a changed site require a matching recorded plat or multiple survey calls.
function collateral(text, strap, legal, address) {
  const [range, township, section, sub, block, lot] = strap.match(/^(.{2})(.{2})(.{2})(.{5})(.{3})(.{4})$/).slice(1)
  const local = [section, township, range, sub, block, lot].join('/')
  const identifiers = text.match(/\b\d{2}\/\d{2}\/\d{2}\/\w{5}\/\w{3}\/\w{4}\b/g)
  if (identifiers) return identifiers.includes(local)
  const plat = legal.match(/^(.+?) BLK (\w+), LOT (\w+)$/)
  if (plat && text.includes('LOT ' + plat[3] + ', BLOCK ' + plat[2] + ', ' + plat[1] + ', ACCORDING TO PLAT')) return true
  const survey = 'SECTION ' + Number(section) + ', TOWNSHIP ' + Number(township) + ' SOUTH, RANGE ' + Number(range) + ' EAST'
  if (text.includes(survey) && legal.includes('SEC ' + Number(section) + '-' + township + '-' + range)) {
    const distances = [...new Set([...legal.matchAll(/\b(\d+\.\d{2})FT/g)].map(m => m[1]))]
    if (distances.filter(d => text.includes(d + ' FEET')).length >= 5) return true
  }
  // Restrict address comparisons to the collateral clause. Ignore office and return addresses.
  const written = text.match(/(?:HAS AN|HAVING AN|HAS THE FOLLOWING) ADDRESS OF (.{1,100}?), (.{1,40}?), FL (\d{5})\b/)
  if (!written || !address.street_number || address.unit_identifier) return false
  const street = written[1].replace(/(\d)["”]/g,'$1TH').replace(/\./g,'')
    .replace(/\bSTREET\b/g,'ST').replace(/\bAVENUE\b/g,'AVE').replace(/\bBOULEVARD\b/g,'BLVD')
  const expected = [address.street_number, address.street_pre_directional_text, address.street_name, address.street_suffix_type, address.street_post_directional_text].filter(Boolean).join(' ').toUpperCase()
  return street === expected && written[2].replace(/\./g,'') === address.city_name && written[3] === address.postal_code
}
export async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const $ = load(await readCapture('agenda'))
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
  const html = await readCapture('property-detail')
  const strap = html.match(/\bvar\s+g_strap\s*=\s*["']([A-Z0-9]{18})["']/i)?.[1]
  if (!strap || strap !== request('property-detail')?.multiValueQueryString?.s?.[0]) {
    throw Error('Property appraiser parcel mismatch')
  }
  const detail = load(html)
  const address = situs(detail)
  const legal = detail('#legal_full_desc').attr('value') || detail('#legal_desc').attr('value') || ''
  const pages = ocr(readCaptureBytes('mortgage'), { pages: 32 })
  const { instrument, amount, recorded, stamp } = recordedLoan(pages)
  if (!(amount > 0) || !collateral(clean(pages.join(' ')).toUpperCase(), strap, clean(legal).toUpperCase(), address)) {
    throw Error('Cannot verify loan amount and parcel against the exhibit')
  }
  const loan = {
    loan_identifier: '12103:' + instrument,
    loan_amount: amount, recording_date: recorded,
    lender_name: 'PINELLAS COUNTY', mortgage_type: 'LocalAgency',
    borrower_count: null, condominium_rider_indicator: null, end_date: null,
    interest_rate_type: null, lien_priority_type: null, loan_closing_date: null,
    loan_purpose_type: null, loan_term_months: null, mers_mortgage_identification_number: null,
    note_amount: null, note_date: null, note_rate_percent: null, occupancy: null,
    planned_unit_development_rider_indicator: null, prepayment_penalty_indicator: null,
    property_address_as_written: null, trustee_name: null
  }
  const borrower = terms(pages, loan, stamp)
  if (borrower) loan.borrower_count = 1
  await writeJson('loan', loan)
  await writeJson('normalized_address', address)
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  }
  await link('loan_has_address', 'loan', 'normalized_address')
  for (const name of ['agenda', 'mortgage', 'property-detail']) {
    const stem = 'source_http_request_' + name.replace('-', '_')
    await writeJson(stem, request(name))
    await link('loan_has_source_http_request', 'loan', stem)
    if (name === 'property-detail') await link('normalized_address_has_source_http_request', 'normalized_address', stem)
    const document = input.capture_documents?.[name]
    if (document) await link('source_http_request_has_source_document', stem, document)
  }
  const deed = { deed_type: 'Mortgage', instrument_number: instrument }
  if (stamp) Object.assign(deed, { book: stamp[1], page: stamp[2] })
  await writeJson('deed', deed)
  await link('loan_has_deed', 'loan', 'deed')
  await link('deed_has_source_http_request', 'deed', 'source_http_request_mortgage')
  await writeJson('parcel', { parcel_identifier: strap.replace(/^(.{2})(.{2})(.{2})(.{5})(.{3})(.{4})$/, '$1 $2 $3 $4 $5 $6') })
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request_property_detail')
  if (borrower) {
    await writeJson('company', { name: borrower, sunbiz_document_number: null })
    await link('company_has_loan', 'company', 'loan')
    await link('company_has_source_http_request', 'company', 'source_http_request_mortgage')
  }
}
