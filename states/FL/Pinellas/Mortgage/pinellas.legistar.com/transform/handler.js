import { load } from 'cheerio'

const clean = value => value.replace(/\s+/g, ' ').trim()
function money(value) {
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d)?$/.test(value)) throw Error('Invalid principal')
  return Number(value.replace(/,/g, ''))
}

function calendarDate(year, month, day) {
  const iso = [year, String(month).padStart(2,'0'), String(day).padStart(2,'0')].join('-')
  if (!/^(?:18|19|20)\d\d-/.test(iso) || !Number.isFinite(Date.parse(iso)) ||
      new Date(iso).toISOString().slice(0,10) !== iso) throw Error('Invalid calendar date')
  return iso
}

// Only the mortgage itself can supply an instrument via its clerk stamp.
// Later subordination agreements must explicitly name the original recording.
function recordedLoan(pages) {
  const front = clean(pages.slice(0, 2).join(' '))
  const stamp = front.match(/^[I1]#:\s*(\d{10})\s+BK:\s*\d+\s+PG:\s*\d+,\s*(\d{2})\/(\d{2})\/(\d{4})\b/i)
  if (stamp && (!stamp[1].startsWith(stamp[4]) || !/COMPTROLLER PINELLAS COUNTY, FL/i.test(front))) {
    throw Error('Inconsistent clerk stamp')
  }
  const date = stamp && calendarDate(stamp[4], stamp[2], stamp[3])
  if (!/PINELLAS COUNTY, (?:FLORIDA, )?a political subdivision of the State of Florida/i.test(front)) {
    throw Error('Missing Pinellas County party')
  }
  const grant = /(?:THIS|THE) (?:LEASEHOLD )?MORTGAGE (?:\(herein Mortgage\) )?is made/i.exec(front)
  const agreement = /SUBORDINATION (?:AND INTERCREDITOR )?AGREEMENT/i.exec(front)
  if (agreement && (!grant || agreement.index < grant.index)) {
    const county = front.match(/Mortgage from Borrower to the County dated [A-Za-z]+ \d+, \d{4} and recorded as Instrument No\. (\d{10}) of the Records .{0,12}County Mortgage/i)
    const sum = front.match(/the County funded under the Program .{0,120}?\(\$([\d,.]+)\) .{0,12}County Loan/i)
    if (county && sum && stamp && county[1] !== stamp[1] && county[1].slice(0,4) <= stamp[4] && /^(?:19|20)\d{8}$/.test(county[1])) {
      return { instrument: county[1], amount: money(sum[1]), recorded: null }
    }
    const recitals = clean(pages.slice(0, 5).join(' '))
    const junior = recitals.match(/Junior Security Instrument.{0,5} means that certain Leasehold Mortgage, Pinellas County .{1,210}for the benefit of Junior Lender, and recorded in the Official Records of Pinellas County on ([A-Za-z]+) (\d{1,2}), (\d{4}) as Instrument No\. (\d{10})/i)
    const principal = recitals.match(/Junior Lender is making a loan .{0,80}original principal amount of \$([\d,]+(?:\.\d{2})?), which Junior Loan/i)
    if (junior && principal && /State of Florida .{0,5}Junior Lender/i.test(front)) {
      const [, name, day, year, instrument] = junior
      const month = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(name.slice(0,3).toUpperCase()) + 1
      if (!month || !instrument.startsWith(year) || instrument === stamp?.[1] || (date && calendarDate(year, month, day) > date)) throw Error('Invalid junior mortgage reference')
      return { instrument, amount: money(principal[1]), recorded: calendarDate(year, month, day) }
    }
    throw Error('No recorded county mortgage reference')
  }
  const principal = front.match(/Borrower is indebted to Lender in the principal sum of [^$]{0,140}\$([\d,]+\.\d{2})/i)
  if (!stamp || !stamp[1].startsWith(stamp[4]) || !principal ||
      !/COMPTROLLER PINELLAS COUNTY, FL/i.test(front) ||
      !grant ||
      !/State of Florida,? \(herein Lender\)/i.test(front)) {
    throw Error('Expected stamped county mortgage with stated principal')
  }
  return { stamp: front.match(/BK:\s*(\d+)\s+PG:\s*(\d+)/i), instrument: stamp[1], amount: money(principal[1]), recorded: date }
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
  if (written) loan.property_address_as_written = written[1]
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
    if (due) loan.end_date = noteDate(due[1])
    if (/prepay (?:this Note at any time without penalty|at any ?time, all or any part of the principal amount of the Note without payment of penalties)/i.test(note)) {
      loan.prepayment_penalty_indicator = false
    }
  }
  return borrower?.[2]
}

function parcelIdentity(html, $, request) {
  const matches = [...html.matchAll(/\bvar\s+g_strap\s*=\s*["'](\d{6}[A-Z0-9]{12})["']/g)]
  const strap = matches[0]?.[1]
  const query = request?.multiValueQueryString?.s
  if (matches.length !== 1 || request?.url !== 'https://www.pcpao.gov/property-details' ||
      request.method !== 'GET' || query?.length !== 1 || strap !== query[0]) {
    throw Error('Pinellas STRAP does not match request')
  }
  const local = strap.replace(/^(..)(..)(..)(.....)(...)(....)$/, '$3-$2-$1-$4-$5-$6')
  if ($('[id="pacel_no"]').length !== 1 || $('#pacel_no').text().trim() !== local) {
    throw Error('Missing or conflicting displayed parcel number')
  }
  return strap
}

const suffixes = ['Ave','Blvd','Cir','Ct','Dr','Hwy','Ln','Pkwy','Pl','Rd','St','Ter','Trl','Way']
function situs($) {
  const lines = ($('#site_address').html() || '').split(/<br\s*\/?>/i).map(s => s.trim().replace(/\s+/g,' ').toUpperCase())
  const city = lines[1]?.match(/^([A-Z][A-Z .'-]*),\s*FL\s+(\d{5})(?:-(\d{4}))?(?: \(UNINCORPORATED\))?$/)
  const fields = lines[0].split(/\s*#\s*/)
  const [street, unit] = fields
  if ($('[id="site_address"]').length !== 1 || lines.length !== 2 || !city || city[2] === '00000' ||
      !/^[A-Z0-9 .'-]+$/.test(street) || fields.length > 2 ||
      (fields.length === 2 && !/^[A-Z0-9][A-Z0-9 .-]*$/.test(unit))) throw Error('Missing or ambiguous Pinellas situs')
  const parts = street.split(' ')
  const number = /^[1-9]\d*[A-Z]?$/.test(parts[0]) ? parts.shift() : null
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = parts.length > 1 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const suffix = parts.length > 1 && suffixes.find(s => s.toUpperCase() === parts[parts.length - 1])
  if (suffix) parts.pop()
  if (!number || !parts.length || !/[A-Z]/.test(parts.join(' ')) ||
      /^(?:UNKNOWN|UNASSIGNED|NONE|VACANT|NO ADDRESS|NO SITE ADDRESS|N A|TBD)$/.test(parts.join(' ')) ||
      (parts.length === 1 && suffixes.some(s => s.toUpperCase() === parts[0]))) throw Error('Missing property street or number')
  return {
    city_name: city[1], county_name: 'Pinellas', country_code: 'US', state_code: 'FL',
    postal_code: city[2], plus_four_postal_code: city[3] || null,
    street_number: number, street_name: parts.join(' '), street_suffix_type: suffix || null,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: unit || null, route_number: null
  }
}

function streetKey(value) {
  const words = {
    AVENUE: 'AVE', BOULEVARD: 'BLVD', CIRCLE: 'CIR', COURT: 'CT', DRIVE: 'DR', HIGHWAY: 'HWY',
    LANE: 'LN', PARKWAY: 'PKWY', PLACE: 'PL', ROAD: 'RD', STREET: 'ST', TERRACE: 'TER',
    TRAIL: 'TRL', SOUTH: 'S', NORTH: 'N', EAST: 'E', WEST: 'W'
  }
  return value.toUpperCase().replace(/\./g,'').trim().split(/\s+/).map(part => words[part] || part).join(' ')
    .replace(/\s+(?:UNIT |APT |#\s*)/g, ' #')
}

function projectStreets(text) {
  return [...new Set([...text.matchAll(/\blocated at\s+(\d+[A-Z]?\s+[\w .#'-]{1,70}?)(?=,|\s+in\s+|\s+within\s+)/gi)]
    .map(match => streetKey(match[1])))]
}

// Restrict the comparison to the actual grant or the exhibit's property
// address. Never match a borrower's mailing address or a lender's office.
function collateral(text, strap, legal, address) {
  const local = strap.replace(/^(..)(..)(..)(.....)(...)(....)$/, '$3/$2/$1/$4/$5/$6')
  const identifiers = text.match(/\b\d{2}[-/]\d{2}[-/]\d{2}[-/][A-Z0-9]{5}[-/][A-Z0-9]{3}[-/][A-Z0-9]{4}\b/g)
  if (identifiers && !identifiers.some(id => id.replace(/-/g,'/') === local)) return false
  const written = text.match(/(?:WHICH HAS (?:AN|THE FOLLOWING) ADDRESS OF|PROPERTY ADDRESS:)\s*(\d+[A-Z]? [^,]{1,100}),\s*([A-Z .'-]+),\s*(?:FL|FLORIDA) (\d{5})\b/)
  if (written) {
    const street = streetKey(written[1].split(' AKA ')[0])
    const expected = [address.street_number, address.street_pre_directional_text, address.street_name,
      address.street_suffix_type, address.street_post_directional_text,
      address.unit_identifier && '#' + address.unit_identifier].filter(Boolean).join(' ').toUpperCase()
    if (street === expected && written[2].replace(/\./g,'') === address.city_name && written[3] === address.postal_code) return true
    // A damaged OCR ordinal is not proof of an ordinal. Require separate legal evidence.
    if (address.unit_identifier || /#|\b(?:APT|UNIT|SUITE)\b/.test(street)) return false
  }
  if (address.unit_identifier || /\b(?:UNIT|APT|SUITE)\s+[\w-]+/.test(written?.[1] || '')) return false
  if (identifiers) return !written && new Set(identifiers).size === 1
  const plat = legal.match(/^(.+?) BLK (\w+), LOT (\w+)$/)
  if (plat && text.includes('LOT ' + plat[3] + ', BLOCK ' + plat[2] + ', ' + plat[1] + ', ACCORDING TO PLAT')) return true
  // Replats can contain a recorded exception. Require subdivision, block,
  // lot and the same exception length, independently of OCR street spelling.
  const exception = legal.match(/^(.+?) BLK (\w+), LOT (\w+) LESS ([NSWE])'?\s*LY (\d+)FT$/)
  if (exception) {
    const ordinals = ['FIRST','SECOND','THIRD','FOURTH','FIFTH','SIXTH','SEVENTH','EIGHTH','NINTH','TENTH']
    const name = exception[1].replace(/\bBLK\b/g, 'BLOCK')
      .replace(/\b(\d+)(?:ST|ND|RD|TH)\b/g, (word, n) => ordinals[Number(n) - 1] || word)
    const direction = { N: 'NORTH', S: 'SOUTH', W: 'WEST', E: 'EAST' }[exception[4]]
    const legalText = text.replace(/\s*-\s*/g, ' ').replace(/\.00 FEET/g, ' FEET')
    if (legalText.includes('PLAT OF ' + name + ' AS RECORDED') &&
        legalText.includes('LOT ' + exception[3] + ', BLOCK ' + exception[2] + ', LESS THE ' +
          direction + ' ' + exception[5] + ' FEET')) return true
  }
  const [section, township, range] = local.split('/').map(Number)
  const survey = 'SECTION ' + section + ', TOWNSHIP ' + township + ' SOUTH, RANGE ' + range + ' EAST'
  if (!legal.includes('SEC ' + section + '-' + township + '-' + range) || !text.includes(survey)) return false
  const calls = [...legal.matchAll(/\b(\d+\.\d{2})FT/g)].map(m => m[1])
  const exhibit = [...text.slice(text.indexOf(survey)).matchAll(/\b(\d+\.\d{2}) FEET/g)].map(m => m[1])
  return new Set(calls).size >= 5 && exhibit.join('|').includes(calls.join('|'))
}

export async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const $ = load(await readCapture('agenda'))
  const request = name => input.captures.captures.find(c => c.name === name)?.request
  const agenda = request('agenda')
  const action = './LegislationDetail.aspx?GUID=' + agenda?.multiValueQueryString?.GUID?.[0] +
    '&ID=' + agenda?.multiValueQueryString?.ID?.[0]
  if (agenda?.url !== 'https://pinellas.legistar.com/LegislationDetail.aspx' ||
      $('#aspnetForm').attr('action') !== action || !$('#ctl00_ContentPlaceHolder1_lblTitle2').text().trim() ||
      request('mortgage')?.url !== 'https://pinellas.legistar.com/View.ashx') throw Error('Agenda identity mismatch')
  const query = request('mortgage')?.multiValueQueryString
  const id = query?.ID?.[0]
  const guid = query?.GUID?.[0]
  const linkPrefix = 'View.ashx?M=F&ID=' + id + '&GUID=' + guid
  const attached = $('#ctl00_ContentPlaceHolder1_lblAttachments2 a').filter((_, a) => {
    const label = $(a).text().trim()
    if (!/\b(?:mortgage|mort|subordination)\b/i.test(label) || /release|satisfaction|assignment|draft|amendment|omb[. ]?review/i.test(label)) return false
    const path = $(a).attr('href') || ''
    return path === linkPrefix || path.startsWith(linkPrefix + '&')
  })
  if (query?.M?.[0] !== 'F' || !/^\d+$/.test(id) || !guid || id !== input.captures.request_identifier || attached.length !== 1) throw Error('Unmatched mortgage attachment')
  const html = await readCapture('property-detail')
  const detail = load(html)
  const strap = parcelIdentity(html, detail, request('property-detail'))
  const address = situs(detail)
  const search = request('parcel-search')
  const result = JSON.parse(await readCapture('parcel-search'))
  if (search?.url !== 'https://www.pcpao.gov/dal/quicksearch/searchProperty' || search.method !== 'POST' ||
      result.recordsTotal !== 1 || result.data.length !== 1 ||
      load(result.data[0][0])('input[id^="select_strap_"]').attr('value') !== strap) {
    throw Error('Appraiser search result does not match detail')
  }
  const project = projectStreets(clean($('#ctl00_ContentPlaceHolder1_divText').text()))
  const street = streetKey(detail('#site_address').html().split(/<br\s*\/?>/i)[0])
  if (result.searchsort === 'address') {
    if (!project.includes(street) || streetKey(result.input) !== street ||
        streetKey(result.data[0][5]) !== street) throw Error('Agenda, search and situs disagree')
  } else if (result.searchsort !== 'owner' || !result.input ||
             !clean($('#ctl00_ContentPlaceHolder1_lblTitle2').text()).toUpperCase().includes(result.input.toUpperCase())) {
    throw Error('Owner search absent from agenda')
  }
  const legal = detail('#legal_full_desc').attr('value') || detail('#legal_desc').attr('value') || ''
  const pages = ocr(readCaptureBytes('mortgage'), { pages: 32 })
  const { instrument, amount, recorded, stamp } = recordedLoan(pages)
  if (!/^(?:19|20)\d{8}$/.test(instrument)) throw Error('Invalid instrument')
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
  if ((loan.note_date && recorded && loan.note_date > recorded) ||
      (loan.end_date && loan.note_date && loan.end_date < loan.note_date)) throw Error('Inconsistent loan dates')
  if (borrower && !/\bAND\b|;| & /i.test(borrower) && /\(herein Borrower\)|\([“"]Borrower[”"]\)/i.test(clean(pages.slice(0,3).join(' ')))) {
    loan.borrower_count = 1
  }
  await writeJson('loan', loan)
  await writeJson('normalized_address', address)
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  }
  await link('loan_has_address', 'loan', 'normalized_address')
  for (const name of ['agenda', 'mortgage', 'property-detail', 'parcel-search']) {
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
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request_parcel_search')
  await link('parcel_has_source_http_request', 'parcel', 'source_http_request_property_detail')
  if (borrower) {
    await writeJson('company', { name: borrower, sunbiz_document_number: null })
    await link('company_has_loan', 'company', 'loan')
    await link('company_has_source_http_request', 'company', 'source_http_request_mortgage')
  }
}
