import { load } from 'cheerio'

class InvalidEvidence extends Error {
  constructor(reason) {
    super(reason)
    this.reason = reason
  }
}

const clean = value => value.replace(/\s+/g, ' ').trim()
function money(value) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(value)) throw new InvalidEvidence('INVALID_LOAN_PRINCIPAL')
  return Number(value.replace(/,/g, ''))
}

function calendarDate(year, month, day) {
  const iso = [year, String(month).padStart(2,'0'), String(day).padStart(2,'0')].join('-')
  if (!/^(?:18|19|20)\d\d-/.test(iso) || !Number.isFinite(Date.parse(iso)) ||
      new Date(iso).toISOString().slice(0,10) !== iso) throw new InvalidEvidence('INVALID_MORTGAGE_DATE')
  return iso
}

// The legislative portal identifies the attachment. The clerk's recording
// stamp and the executed granting instrument establish the loan.
function recordedLoan(pages) {
  const front = clean(pages.slice(0, 2).join(' '))
  const stamp = front.match(/^[I1]#:\s*(\d{10})\s+BK:\s*(\d+)\s+PG:\s*(\d+),\s*(\d{2})\/(\d{2})\/(\d{4})\b.{0,40}?RECORDING (\d+) PAGES?\b/i)
  if (!stamp || !stamp[1].startsWith(stamp[6]) || Math.min(4, Number(stamp[7])) !== pages.length ||
      !/COMPTROLLER PINELLAS COUNTY, FL/i.test(front) ||
      /\b(?:SUBORDINATION|MODIFICATION|ASSIGNMENT OF MORTGAGE|SATISFACTION|DRAFT)\b/i.test(front.slice(0, 600))) {
    throw new InvalidEvidence('INVALID_RECORDING_STAMP')
  }
  const [, instrument, book, page, month, day, year] = stamp
  const recorded = calendarDate(year, month, day)
  for (let i = 1; i < pages.length; i++) {
    const header = clean(pages[i]).match(/^PINELLAS COUNTY FL OFF\. REC\. BK (\d+) PG (\d+)\b/i)
    if (header && (header[1] !== book || Number(header[2]) !== Number(page) + i)) {
      throw new InvalidEvidence('CONFLICTING_RECORDING_PAGES')
    }
  }
  const grant = /(?:THIS|THE) (?:LEASEHOLD )?MORTGAGE (?:\(herein Mortgage\) )?is made as of\b/i.exec(front)
  if (!grant || /\bSUBORDINATION\b/i.test(front.slice(0, grant.index)) ||
      !/PINELLAS COUNTY, (?:FLORIDA, )?a political subdivision of the State of Florida,? \(herein Lender\)/i.test(front)) {
    throw new InvalidEvidence('MISSING_ORIGINAL_MORTGAGE')
  }
  // The recording stamp establishes recording. Signature pages may fall outside the OCR window.
  const principal = front.match(/Borrower is indebted to Lender in the principal sum of [^$]{0,140}\$([\d,]+\.\d{2})(?!\d)/i)
  if (!principal) throw new InvalidEvidence('MISSING_LOAN_PRINCIPAL')
  const amount = money(principal[1])
  const cover = front.match(/ORIGINAL PRINCIPAL AMOUNT OF \$([\d,]+\.\d{2})/i)
  if (!(amount > 0) || (cover && money(cover[1]) !== amount)) throw new InvalidEvidence('INVALID_LOAN_AMOUNT')
  return { instrument, recorded, book, page, amount }
}

function noteDate(value) {
  if (!value) return null
  const date = value.replace(/^(\d+)(?:st|nd|rd|th)? (?:day )?of (\w+), (\d{4})$/i, '$2 $1, $3')
  const match = /^(\w+) (\d{1,2}), (\d{4})$/.exec(date)
  if (!match) return null
  const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(match[1].slice(0,3).toUpperCase()) + 1
  const iso = [match[3], String(month).padStart(2,'0'), match[2].padStart(2,'0')].join('-')
  return month && Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().startsWith(iso) ? iso : null
}

// Restrict terms to the County's own note. Other exhibits discuss several different loans.
function terms(pages, loan) {
  const front = clean(pages.slice(0, 3).join(' '))
  const borrower = front.match(/Mortgage (?:\(herein Mortgage\) )?is made as of the\s*(.{1,38}?\d{4}), between (.{1,85}?, (?:LLLP|LLC|Ltd\.?|Inc\.?))(?=,? (?:whose|a ))/i)
  if (/Promissory Note of even date \(herein Note\)/i.test(front)) {
    loan.note_date = noteDate(borrower?.[1])
    loan.note_amount = loan.loan_amount
  }
  const text = clean(pages.join(' '))
  const header = text.match(/Closing Date: (.{1,40}?\d{4})\.? [({]?\$([\d,]+\.\d{2})\)? 1\. Intent\. .{0,15}Promissory Note/i)
  if (header && money(header[2]) !== loan.loan_amount) throw new InvalidEvidence('CONFLICTING_LOAN_AMOUNT')
  if (header && loan.note_date && noteDate(header[1]) === loan.note_date) {
    const note = text.slice(header.index, header.index + 9500)
    loan.loan_closing_date = loan.note_date
    const due = note.match(/Note is due and payable,? on or before (\w+ \d+, \d{4})/i)
    const term = front.match(/deferred until maturity which is \w+ \((\d+)\) years from the date of this Mortgage/i)
    const fixed = note.match(/Interest on outstanding principal will accrue at the fixed rate of ([\d.]+)%/i)
    if (fixed && /^\d+(?:\.\d+)?$/.test(fixed[1])) {
      loan.interest_rate_type = 'Fixed'
      loan.note_rate_percent = Number(fixed[1])
    }
    if (term) {
      loan.loan_term_months = Number(term[1]) * 12
      const [year, month, day] = loan.note_date.split('-')
      loan.end_date = calendarDate(Number(year) + Number(term[1]), month, day)
    }
    if (due) {
      const maturity = noteDate(due[1])
      if (loan.end_date && maturity && loan.end_date !== maturity) throw new InvalidEvidence('CONFLICTING_MATURITY_DATES')
      if (maturity) loan.end_date = maturity
    }
    if (/prepay (?:this Note at any time without penalty|at any ?time, all or any part of the principal amount of the Note without payment of penalties)/i.test(note)) {
      loan.prepayment_penalty_indicator = false
    }
  }
  return borrower?.[2]
}

function streetKey(value) {
  const words = {
    AVENUE: 'AVE', BOULEVARD: 'BLVD', CIRCLE: 'CIR', COURT: 'CT', DRIVE: 'DR', HIGHWAY: 'HWY',
    LANE: 'LN', PARKWAY: 'PKWY', PLACE: 'PL', ROAD: 'RD', STREET: 'ST', TERRACE: 'TER',
    TRAIL: 'TRL', SOUTH: 'S', NORTH: 'N', EAST: 'E', WEST: 'W'
  }
  return value.toUpperCase().replace(/\./g,'').trim().split(/\s+/).map(part => words[part] || part).join(' ')
}

// Require the collateral clause in the mortgage grant. A party's principal
// address, a notary address or the agenda's project location is insufficient.
function collateral(pages) {
  const front = clean(pages.slice(0, 3).join(' '))
  const standard = front.match(/Borrower does hereby mortgage, grant and convey to Lender\b.{0,800}?which has (?:an|the following) address of (.{1,170}?),? located in (?:the )?County of Pinellas, State of Florida\b/i)
  const leasehold = front.match(/Borrower is the ground lessee\b.{0,340}?Pinellas County, Florida, having an address of (.{1,170}?), as more particularly described in Exhibit A.{0,160}?Borrower does hereby mortgage, grant and convey to Lender.{0,100}?leasehold interest in the Land\b/i)
  const grant = standard || leasehold
  if (!grant || (standard && leasehold)) {
    // The clause is there but no whole address could be cut out of it: an invalid reading.
    const cut = !grant && /\b(?:which has (?:an|the following)|having an) address of\b/i.test(front)
    if (cut) throw misread()
    throw new InvalidEvidence('INVALID_COLLATERAL_ADDRESS')
  }
  const written = grant[1]
  const note = clean(pages.join(' ')).split(/Closing Date:/i)[1]
  const repeated = note?.match(/which has (?:an address|addresses|the following address) of (.{1,170}?),? located in (?:the )?County of Pinellas\b/i)
  const compare = street => streetKey(street).replace(/,/g, '').replace(/\bFLORIDA\b/, 'FL')
  if (repeated && compare(repeated[1]) !== compare(written)) throw new InvalidEvidence('CONFLICTING_COLLATERAL')
  const match = /^([1-9]\d*[A-Z]?)\s+([A-Z0-9 .'-]+?)(?:,?\s+(?:UNIT|APT|#)\s*([A-Z0-9-]+))?,\s*([A-Z .'-]+),\s*(?:FL|FLORIDA)\s*(\d{5})(?:-(\d{4}))?$/i.exec(written)
  if (!match || match[5] === '00000' || /\b(?:UNKNOWN|TBD|UNASSIGNED|NONE|AKA|SUITE|UNIT|APT)\b/i.test(match[2])) {
    throw misread()
  }
  const parts = streetKey(match[2]).split(' ')
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const suffix = ['Ave','Blvd','Cir','Ct','Dr','Hwy','Ln','Pkwy','Pl','Rd','St','Ter','Trl','Way']
    .find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix || parts.length < 2) throw misread()
  parts.pop()
  if (!/[A-Z]/.test(parts.join(' '))) throw misread()
  const address = {
    city_name: match[4].toUpperCase().replace(/\./g, ''), county_name: 'Pinellas', country_code: 'US', state_code: 'FL',
    postal_code: match[5], plus_four_postal_code: match[6] || null,
    street_number: match[1].toUpperCase(), street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: match[3]?.toUpperCase() || null, route_number: null
  }
  return { address, written }
}

// An address that one OCR engine's text does not yield as a whole, valid address.
const misread = () => Object.assign(new InvalidEvidence('UNREADABLE_COLLATERAL'), { misread: true })

// One engine can misread the address line, say `2 SAMPLE WAV` for `2 SAMPLE WAY`. When the address
// in the usual reading is invalid, take the valid address another engine read. A conflict still
// refuses, and so does a mortgage with no valid reading, with the first failure.
function validCollateral(pages, engines) {
  try {
    return collateral(pages)
  } catch (failure) {
    if (!(failure instanceof InvalidEvidence) || !failure.misread) throw failure
    const valid = []
    for (const engine of ['vision', 'tesseract', 'livetext']) {
      try {
        valid.push(collateral(engines.map(page => page[engine] || '')))
      } catch (other) {
        if (!(other instanceof InvalidEvidence) || other.reason === 'CONFLICTING_COLLATERAL') throw other
      }
    }
    if (!valid.length || valid.some(other => JSON.stringify(other.address) !== JSON.stringify(valid[0].address))) throw failure
    return valid[0]
  }
}

function parseMortgage(pages, engines) {
  const { instrument, amount, recorded, book, page } = recordedLoan(pages)
  const { address, written } = validCollateral(pages, engines)
  const loan = {
    loan_identifier: '12103:' + instrument,
    loan_amount: amount, recording_date: recorded,
    lender_name: 'PINELLAS COUNTY', mortgage_type: 'LocalAgency',
    borrower_count: null, condominium_rider_indicator: null, end_date: null,
    interest_rate_type: null, lien_priority_type: null, loan_closing_date: null,
    loan_purpose_type: null, loan_term_months: null, mers_mortgage_identification_number: null,
    note_amount: null, note_date: null, note_rate_percent: null, occupancy: null,
    planned_unit_development_rider_indicator: null, prepayment_penalty_indicator: null,
    property_address_as_written: written, trustee_name: null
  }
  const borrower = terms(pages, loan)
  if ((loan.note_date && recorded && loan.note_date > recorded) ||
      (loan.end_date && loan.note_date && loan.end_date < loan.note_date)) throw new InvalidEvidence('INCONSISTENT_LOAN_DATES')
  if (borrower && !/\bAND\b|;| & /i.test(borrower) && /\(herein Borrower\)|\([“"]Borrower[”"]\)/i.test(clean(pages.slice(0,3).join(' ')))) {
    loan.borrower_count = 1
  }
  return { instrument, book, page, address, loan, borrower }
}

export async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship, reject }) {
  if (input.captures.captures.map(c => c.name).sort().join() !== 'agenda,mortgage' ||
      input.captures.captures.some(c => c.request?.method !== 'GET')) return reject('INVALID_MORTGAGE_CAPTURES')
  const $ = load(await readCapture('agenda'))
  const request = name => input.captures.captures.find(c => c.name === name)?.request
  const agenda = request('agenda')
  const action = './LegislationDetail.aspx?GUID=' + agenda?.multiValueQueryString?.GUID?.[0] +
    '&ID=' + agenda?.multiValueQueryString?.ID?.[0]
  if (agenda?.url !== 'https://pinellas.legistar.com/LegislationDetail.aspx' ||
      $('#aspnetForm').attr('action') !== action || !$('#ctl00_ContentPlaceHolder1_lblTitle2').text().trim() ||
      request('mortgage')?.url !== 'https://pinellas.legistar.com/View.ashx') return reject('INVALID_AGENDA_IDENTITY')
  const query = request('mortgage')?.multiValueQueryString
  const id = query?.ID?.[0]
  const guid = query?.GUID?.[0]
  const linkPrefix = 'View.ashx?M=F&ID=' + id + '&GUID=' + guid
  const attached = $('#ctl00_ContentPlaceHolder1_lblAttachments2 a').filter((_, a) => {
    const label = $(a).text().trim()
    if (!/\b(?:mortgage|mort)\b/i.test(label) || /release|satisfaction|assignment|subordination|modification|draft|amendment|omb[. ]?review/i.test(label)) return false
    const path = $(a).attr('href') || ''
    return path === linkPrefix || path.startsWith(linkPrefix + '&')
  })
  if (query?.M?.[0] !== 'F' || !/^\d+$/.test(id) || !guid || id !== input.captures.request_identifier || attached.length !== 1) return reject('UNMATCHED_ATTACHMENT')
  const engines = ocr(readCaptureBytes('mortgage'), { engines: true, pages: 4 })
  const pages = engines.map(page => page.vision || page.tesseract || page.livetext || '')
  if (!pages[0]?.trim()) throw Error('Mortgage OCR returned no first page text')
  let evidence
  try {
    evidence = parseMortgage(pages, engines)
  } catch (error) {
    if (error instanceof InvalidEvidence) return reject(error.reason)
    throw error
  }
  const { instrument, book, page, address, loan, borrower } = evidence
  await writeJson('loan', loan)
  await writeJson('normalized_address', address)
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  }
  await link('loan_has_address', 'loan', 'normalized_address')
  for (const name of ['agenda', 'mortgage']) {
    const stem = 'source_http_request_' + name.replace('-', '_')
    await writeJson(stem, request(name))
    await link('loan_has_source_http_request', 'loan', stem)
    if (name === 'mortgage') await link('normalized_address_has_source_http_request', 'normalized_address', stem)
    const document = input.capture_documents?.[name]
    if (document) await link('source_http_request_has_source_document', stem, document)
  }
  const deed = { deed_type: 'Mortgage', instrument_number: instrument, book, page }
  await writeJson('deed', deed)
  await link('loan_has_deed', 'loan', 'deed')
  await link('deed_has_source_http_request', 'deed', 'source_http_request_mortgage')
  if (borrower) {
    await writeJson('company', { name: borrower, sunbiz_document_number: null })
    await link('company_has_loan', 'company', 'loan')
    await link('company_has_source_http_request', 'company', 'source_http_request_mortgage')
  }
}
