import * as cheerio from 'cheerio'

const tidy = s => s.replace(/\s+/g, ' ').trim()
const numeric = s => {
  const value = (s || '').replace(/[$,]/g, '')
  return /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : null
}
const blanks = names => Object.fromEntries(names.split(' ').map(k => [k, null]))

function addressOf(raw) {
  const line = tidy(raw).toUpperCase()
  const match = /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?(.+?) (DR|BLVD|LN|ST|RD|CT|WAY|CIR|TRL|PKWY|PL|AVE|TER|PASS|LOOP|PARK|CV|XING|RUN|SQ|BND|PT|PATH|GROVE|VW|GLN|TRCE|HWY|WALK|COVE|BAY|FALLS|RIDGE|CRK)(?: ([NS][EW]?|[EW]))?(?: (?:#|APT |UNIT |STE )([A-Z0-9-]+))?, ([A-Z '-]+), TX (\d{5})(?:-(\d{4}))?$/.exec(line)
  if (!match || /\b(?:APT|UNIT|STE)\b|#/.test(match[3])) throw Error('Unhandled Fort Bend situs or unit')
  const [, number, pre, street, suffix, post, unit, city, zip, plus] = match
  const abbr = ({ GROVE: 'GRV', COVE: 'CV', FALLS: 'FLS', RIDGE: 'RDG' })[suffix] || suffix
  return {
    country_code: 'US', state_code: 'TX', county_name: 'Fort Bend', city_name: city,
    street_number: number, street_name: street, street_pre_directional_text: pre || null,
    street_post_directional_text: post || null, street_suffix_type: abbr[0] + abbr.slice(1).toLowerCase(),
    postal_code: zip, plus_four_postal_code: plus || null, unit_identifier: unit || null, route_number: null,
  }
}

export const config = { timeoutMs: 360000 }

function dateOf(raw) {
  if (!raw) return null
  const numericDate = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  const words = /^([A-Z]+) (\d{1,2}),? (\d{4})$/i.exec(raw)
  if (!numericDate && !words) return null
  const [, m, d, year] = numericDate || words
  const month = words ? 1 + 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(m.slice(0, 3).toUpperCase()) : +m
  const iso = year + '-' + String(month).padStart(2, '0') + '-' + d.padStart(2, '0')
  return Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().slice(0, 10) === iso ? iso : null
}

function streetKey(text) {
  const suffixes = {
    LANE: 'LN', DRIVE: 'DR', TRAIL: 'TRL', COURT: 'CT', BOULEVARD: 'BLVD', STREET: 'ST',
    AVENUE: 'AVE', ROAD: 'RD', CIRCLE: 'CIR', PLACE: 'PL', PARKWAY: 'PKWY', TEXAS: 'TX',
  }
  return tidy(text.toUpperCase().replace(/[,.]/g, ' ')).split(' ').map(w => suffixes[w] || w).join(' ')
}

// Only a labelled collateral or the address in the heading before the notice.
// An address elsewhere could be the courthouse, a law office or a servicer.
function collateral(page) {
  const labelled = [...page.matchAll(/Property Address:\s*([\d][^\n]{4,120}?\b(?:TX|TEXAS)\s+\d{5}(?:-\d{4})?)\b/gi)]
  if (labelled.length) return labelled.length === 1 ? tidy(labelled[0][1]).replace(/^(\d+), /, '$1 ') : null
  const heading = page.split(/NOTICE OF /i)[0].slice(0, 200)
  const match = /(?:^|\n)\s*(\d{1,6} [\w ,.'-]+(?:\n[\w ,.'-]+)?\bTX \d{5}(?:-\d{4})?)\b/i.exec(heading)
  return match ? tidy(match[1]) : null
}

function fileNumber(page) {
  return /\bT\.?S\.?\s*(?:#|No\.?)\s*:?\s*(\d{2,4}-\d{4,8}(?:-TX)?)/i.exec(page)?.[1]
}

function noteParties(text) {
  const note = /promissory note in the original principal amount of \$[\d,.]+ executed by (.+?), and payable to the order of/i.exec(text)
  const trust = /(?:Deed of Trust|Contract Lien) executed by (.+?), securing the payment/i.exec(text)
  if (!note && !trust) return {}
  const names = (note || trust)[1].replace(/, (?:AN? (?:UNMARRIED (?:MAN|WOMAN)|MARRIED COUPLE)|MARRIED TO EACH OTHER|HUSBAND AND WIFE),?/gi, '')
    .split(/,? AND\.? /i)
  if (!names.every(n => /^[a-z'-]+ (?:[a-z'-]+\.? )?[a-z'-]+$/i.test(n)) || names.some(n => /\b(?:LLC|INC|TRUST|BANK|LTD|CORP)\b/i.test(n))) return {}
  return { names, count: note ? names.length : null }
}

function parseTerms(page, next, cad) {
  if (!/Notice of .*?Trustee/i.test(page) || !/Instrument to be Foreclosed/i.test(page)) return null
  const written = collateral(page)
  if (!written || streetKey(written) !== streetKey(cad.street)) return null
  const file = fileNumber(page)
  const more = file && file === fileNumber(next) ? next : ''
  const text = tidy(page + ' ' + more).replace(/[’‘]/g, "'")
    .replace(/Deed\. of Trust/gi, 'Deed of Trust').replace(/r2corded/gi, 'recorded')
    .replace(/Contract [^a-z0-9]{1,3}[a-z]? Lien dated/i, 'Contract Lien dated').replace(/Servicés/g, 'Services')
  const dates = [...text.matchAll(/Deed of Trust(?: or Contract Lien)? (?:is )?dated ([A-Z]+ \d{1,2},? \d{4}|\d{1,2}\/\d{1,2}\/\d{4})/gi)]
  const platted = [...text.matchAll(/\bLOT (?:[A-Z -]+\()?([0-9]+)\)?, (?:IN )?BLOCK (?:[A-Z -]+\()?([0-9]+)\)?[, ]/gi)]
  if (dates.length !== 1 || platted.length !== 1 || platted[0][1] !== cad.lot || platted[0][2] !== cad.block)
    throw Error('Missing or conflicting deed date or platted lot/block')
  const dated = dateOf(dates[0][1])
  // Stop before any later modification, assignment or other recording.
  const original = text.slice(dates[0].index + dates[0][0].length).split(/The subject Deed|Loan Modification|Property Address|Obligations? Secured/i)[0]
  const instruments = [...original.matchAll(/(?:Clerk's (?:File|Instrument) No\.?|Instrument Number|in Document) (20\d{8})\b/gi)]
  if (instruments.length !== 1 || !dated || !/Fort Bend County/i.test(original)) throw Error('Ambiguous original deed of trust')
  const instrument = instruments[0][1]
  // Restrict this parser to deed pairs corroborated by the CAD transfer table.
  if (!cad.transfers.some(t => t.iso === dated && /^\d{10}$/.test(t.instrument) &&
      Number(t.instrument) + 1 === Number(instrument))) throw Error('No matching CAD conveyance for this security instrument')
  const recorded = dateOf(/recorded (?:on )?(\d{1,2}\/\d{1,2}\/\d{4})/i.exec(original)?.[1])
  if (recorded && (recorded < dated || !instrument.startsWith(recorded.slice(0, 4)))) throw Error('Inconsistent filing date')
  const amounts = [...text.matchAll(/original (?:principal )?amount of \$\s*((?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})(?!\d)/gi)]
  if (amounts.length !== 1) throw Error('Expected a single explicit original amount')
  const amount = numeric(amounts[0][1])
  const lender = /as nominee for ([A-Z\d., '&-]+?),? its successors and assigns/i.exec(text)?.[1] ||
    /grantor\(s\) and ([A-Z\d., '&-]+?)[.,] as Lender/i.exec(text)?.[1] ||
    /extensions of the promissory note\. ([A-Z\d., '&-]+?) is the current mortgagee/i.exec(text)?.[1]
  const trustee = /does name and appoint ([\w .,&'-]+?), located at [^;]{1,120}?, Substitute Trustee to act/i.exec(text)?.[1]
  const parties = noteParties(text)
  return {
    instrument, parties: parties.names || [],
    loan: {
      ...blanks('borrower_count end_date lien_priority_type loan_amount loan_closing_date loan_purpose_type lender_name mortgage_type note_amount note_date note_rate_percent occupancy prepayment_penalty_indicator recording_date loan_identifier mers_mortgage_identification_number loan_term_months interest_rate_type trustee_name property_address_as_written condominium_rider_indicator planned_unit_development_rider_indicator'), loan_identifier: '48157:' + instrument, recording_date: recorded,
      loan_amount: amount, note_amount: /promissory note in the original principal amount/i.test(text) ? amount : null,
      lender_name: lender || null, trustee_name: trustee || null, borrower_count: parties.count || null,
      property_address_as_written: written,
    },
  }
}

export async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const $ = cheerio.load(await readCapture('appraisal'))
  const field = key => tidy($('[id$="_View_td' + key + '"]').text())
  const cells = row => $(row).children('td').toArray().map(td => tidy($(td).text()))
  const rows = key => $('[id$="_View_' + key + '"] tr').toArray().map(cells).filter(r => r.length)
  const id = field('PropertyID')
  const url = 'https://esearch.fbcad.org/Property-Detail/PropertyQuickRefID/' + id
  const request = input.captures.captures.find(c => c.name === 'appraisal').request
  if (!/^R\d+$/.test(id) || request.url !== url) throw Error('CAD request and returned parcel disagree')
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to })
  async function source(capture, name, req) {
    await writeJson(name, req)
    const doc = input.capture_documents?.[capture]
    if (doc) await link('source_http_request_has_source_document', name, doc)
  }
  await source('appraisal', 'source_http_request', request)
  async function entity(type, value, name = type, ref = 'source_http_request') {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, ref)
    return name
  }
  const situs = addressOf(field('PropertyAddress'))
  await entity('normalized_address', situs)
  const legal = field('GILegalDescription')
  const lot = legal.match(/\bLOT\s+([\w-]+)/i)?.[1] || null
  const block = legal.match(/\bBLOCK\s+([\w-]+)/i)?.[1] || null
  // The instrument column also contains plat slides. Do not create sales from
  // those or from rows lacking a transfer date and any reported sale price.
  const transfers = []
  for (const [date, seller, buyer, instrument, volumePage] of rows('tblSalesHistoryData')) {
    if (!date || date === '-' || /^slide\b/i.test(instrument)) continue
    const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date)
    if (!parts) throw Error('Unexpected CAD deed date')
    const iso = parts[3] + '-' + parts[1].padStart(2, '0') + '-' + parts[2].padStart(2, '0')
    if (new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid CAD deed date')
    transfers.push({ iso, seller, buyer, instrument, volumePage })
  }
  transfers.sort((a, b) => b.iso.localeCompare(a.iso))
  const notice = input.captures.captures.find(c => c.name === 'notices').request
  if (!/^https:\/\/www\.fortbendcountytx\.gov\/sites\/default\/files\/.+\/research-foreclosures\/[A-Za-z]+-20\d\d\.pdf$/.test(notice.url))
    throw Error('Expected a Fort Bend clerk monthly foreclosure packet')
  if (situs.unit_identifier || !lot || !block) throw Error('Require an unambiguous single-lot situs without a unit')
  const cad = { street: field('PropertyAddress'), lot, block, transfers }
  // Restrict OCR to the opening notices. Do not append adjacent pages
  // unless the trustee file reference on both pages is identical.
  const pages = ocr(readCaptureBytes('notices'), { pages: 36 })
  const hits = new Map()
  for (const [i, page] of pages.entries()) {
    const match = parseTerms(page, pages[i + 1] || '', cad)
    if (!match) continue
    if (hits.has(match.instrument) && JSON.stringify(hits.get(match.instrument)) !== JSON.stringify(match))
      throw Error('Conflicting terms for repeated notice')
    hits.set(match.instrument, match)
  }
  if (hits.size !== 1) throw Error('Require one distinct, corroborated trust instrument in the notice window')
  const [{ instrument, parties, loan }] = hits.values()
  const ref = 'source_http_request_notices'
  await source('notices', ref, notice)
  await entity('parcel', { parcel_identifier: id })
  await entity('loan', loan, 'loan', ref)
  await entity('deed', { deed_type: 'Deed of Trust', instrument_number: instrument }, 'deed', ref)
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('loan_has_deed', 'loan', 'deed')
  await link('loan_has_address', 'loan', 'normalized_address')
  if (loan.lender_name) {
    await entity('company', { name: loan.lender_name, sunbiz_document_number: null }, 'company', ref)
    await link('company_has_loan', 'company', 'loan')
  }
  for (const [i, full] of parties.entries()) {
    const names = full.toLowerCase().replace(/(^|[ '-])[a-z]/g, s => s.toUpperCase()).split(' ')
    const name = 'person_' + (i + 1)
    await entity('person', {
      first_name: names[0], last_name: names[names.length - 1], middle_name: names.length === 3 ? names[1] : null,
      prefix_name: null, suffix_name: null, birth_date: null, us_citizenship_status: null, veteran_status: null,
    }, name, ref)
    await link('person_has_loan', name, 'loan')
  }
}
