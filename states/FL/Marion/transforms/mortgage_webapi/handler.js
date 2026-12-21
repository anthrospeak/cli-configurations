const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
function parcel(v) {
  if (typeof v !== 'string' || !/^[A-Z0-9][A-Z0-9+-]{3,29}$/.test(v) || !/[1-9]/.test(v))
    throw Error('Invalid Marion parcel identifier')
  return v
}
function situs(line, second = '', city = '', zip = '') {
  let street = clean(line).toUpperCase().replace(/\./g, '')
  const unknown =
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|NONE|NULL|TBD|VACANT|REDACTED|CONFIDENTIAL|EXEMPT|NO ADDRESS|N\/A|UNK|UNAVAILABLE|NO SITUS|NO STREET|UNDETERMINED|UNDISCLOSED|UNDEFINED|INVALID|NOT AVAILABLE|NOT ASSIGNED|NOT APPLICABLE|NO LOCATION|NO SITE ADDRESS|UNADDRESSED|UNDEVELOPED|UNRATED|UNLOCATED|NOT PROVIDED|NOT KNOWN|NO ROAD|NO ADDRESS ASSIGNED|TO BE DETERMINED|NO NAME|NO PHYSICAL ADDRESS|WITHHELD)\b/
  city = clean(city).toUpperCase()
  zip = clean(zip)
  if (
    unknown.test(street) ||
    unknown.test(city) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    (zip && !/^(?!00000|99999)\d{5}$/.test(zip))
  )
    throw invalidSourceRecord;
  let unit = null
  const u = /(?:^|\s)(?:(?:UNIT|APT|STE|SUITE|APARTMENT)\s+|#)\s*#?([A-Z0-9-]+)$/
  const extra = clean(second).toUpperCase()
  const onStreet = street.match(u)
  if (onStreet) {
    unit = onStreet[1]
    street = street.slice(0, onStreet.index)
  }
  if (extra) {
    const m = extra.match(u)
    if (unit || !m || m.index !== 0) throw invalidSourceRecord;
    unit = m[1]
  }
  if (unit && (unknown.test(unit) || !/[A-Z0-9]/.test(unit))) throw invalidSourceRecord;
  if (/#|\b(?:UNIT|APT|STE|SUITE|APARTMENT|BLDG|LOT|PO BOX)\b/.test(street) || !/^[A-Z0-9 '-]+$/.test(street))
    throw invalidSourceRecord;
  const words = street.split(' '),
    number = words.shift()
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Missing street number')
  const dir = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null
  const post = words.length > 1 && dir.test(words.at(-1)) ? words.pop() : null
  const long = {
    LANE: 'LN',
    ROAD: 'RD',
    PLACE: 'PL',
    COURSE: 'CRSE',
    AVENUE: 'AVE',
    DRIVE: 'DR',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    STREET: 'ST',
    COURT: 'CT',
    TERRACE: 'TER',
    TRAIL: 'TRL',
    HIGHWAY: 'HWY',
  }
  const last = words.at(-1)
  const suffix =
    words.length > 1 &&
    'Ave Blvd Cir Ct Crse Dr Hwy Ln Loop Pl Pkwy Rd St Ter Trl Way Run Pass Sq Trce Path Xing Plz Gln'
      .split(' ')
      .find((k) => k.toUpperCase() === (long[last] || last))
  if (suffix) words.pop()
  if (
    !words.length ||
    /^(?:0+|NA|NONE|N A|TEST|TBD|TBA|NOT ON FILE)$/.test(words.join(' ')) ||
    words.some((w) => dir.test(w)) ||
    !/[A-Z1-9]/.test(words.join(''))
  )
    throw Error('Invalid street name')
  return {
    street_number: number,
    street_name: words.join(' '),
    street_pre_directional_text: pre,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: city || null,
    postal_code: zip || null,
    plus_four_postal_code: null,
    county_name: 'Marion',
    state_code: 'FL',
    country_code: 'US',
  }
}
// The original county deferred-loan form repeats the principal in the grant and payment clauses.
function principal(page) {
  const match = page.match(
    /principal sum of ([A-Z _\d/-]{1,150}?)\s*\(\$\s*((?:\d+|\d{1,3}(?:,\d{3})+)\.\d\d)\)/i,
  )
  if (!match || (page.match(/principal sum/gi) || []).length !== 1)
    throw Error('Missing or ambiguous principal')
  const parts = match[1]
    .toUpperCase()
    .replace(/[-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .match(/^([A-Z ]+?)(?: DOLLARS)? AND (\d{1,2})(?:\/100 DOLLARS| CENTS)$/)
  if (!parts) throw Error('Unreadable written principal')
  const low =
    'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split(
      ' ',
    )
  const high = 'TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ')
  let total = 0,
    part = 0
  for (const word of parts[1].split(' ')) {
    if (low.includes(word)) part += low.indexOf(word)
    else if (high.includes(word)) part += (high.indexOf(word) + 2) * 10
    else if (word === 'HUNDRED') part *= 100
    else if (word === 'THOUSAND') {
      total += part * 1000
      part = 0
    } else throw Error('Unexpected principal wording')
  }
  const value = Number(match[2].replace(/,/g, ''))
  if (value <= 0 || Math.round(value * 100) !== (total + part) * 100 + Number(parts[2]))
    throw Error('Written and numeric principal disagree')
  return value
}
function date(year, month, day) {
  if (!/^\d+$/.test(month))
    month =
      'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'
        .split(' ')
        .indexOf(month.toUpperCase()) + 1
  const value = new Date(Date.UTC(+year, +month - 1, +day))
  if (value.getUTCFullYear() !== +year || value.getUTCMonth() !== +month - 1 || value.getUTCDate() !== +day)
    throw invalidSourceRecord;
  return value.toISOString().slice(0, 10)
}
// Superscript ordinal endings often appear as a degree mark in OCR.
function ordinal(_, n) {
  const mod = Number(n) % 100
  return n + (mod >= 11 && mod <= 13 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[mod % 10] || 'th')
}
function instrument(pages, logger) {
  if (pages.length !== 4 || pages.some((p) => !clean(p))) throw Error('Incomplete county mortgage form')
  const [first, second] = pages.map(clean),
    body = clean(pages.join(' '))
  if (
    (body.match(/THIS SUBORDINATE MORTGAGE IS MADE/gi) || []).length !== 1 ||
    !/DEFERRED LOAN MORTGAGE/i.test(first) ||
    !/Mortgagee, Marion County Board of County Commissioners/i.test(first) ||
    !/Borrower does hereby grant, bargain, sell, convey and confirm/i.test(first) ||
    !/situate, lying and being in Marion County, Florida/i.test(first) ||
    !/this second mortgage/i.test(first) ||
    /credit limit|line of credit|subordination agreement/i.test(body)
  )
    throw invalidSourceRecord;
  const stamp = first.match(/DATE:\s*(\d\d)\/(\d\d)\/(\d{4}).{1,170}?FILE\s*#:\s*(\d{10})\s+OR BK/i)
  if (!stamp || [...body.matchAll(/(?:FILE\s*#:|CFN\s*#)\s*(\d+)/gi)].some((m) => m[1] !== stamp[4]))
    throw Error('Missing or conflicting recording stamp')
  const header = first.match(/OR BK\s*(\d+)\s*PGS\s*(\d+)[-–](\d+)/i)
  const footer = first.match(/Book\s*(\d+)\s*\/\s*Page\s*(\d+)\s+CFN\s*#\s*(\d{10})\s+Page 1 of (\d+)/i)
  if (!header && !footer) throw Error('Missing official book and page')
  const book = String(Number((footer || header)[1])),
    page = String(Number((footer || header)[2]))
  if (header && (+header[1] !== +book || +header[2] !== +page || +header[3] < +page + 3))
    throw Error('Conflicting recorder book or page')
  if (footer)
    pages.forEach((text, i) => {
      const mark = clean(text).match(
        /Book\s*(\d+)\s*\/\s*Page\s*(\d+)\s+CFN\s*#\s*(\d{10})\s+Page (\d+) of (\d+)/i,
      )
      if (
        !mark ||
        +mark[1] !== +book ||
        +mark[2] !== +page + i ||
        mark[3] !== stamp[4] ||
        +mark[4] !== i + 1 ||
        mark[5] !== footer[4]
      )
        throw Error('Inconsistent instrument pagination')
    })
  const amount = principal(first)
  if (principal(second) !== amount || (body.match(/principal sum/gi) || []).length !== 2)
    throw invalidSourceRecord;
  const funding = second.match(/funded as follows:\s*\$\s*([\d,]+\.\d\d)/i)
  if (funding && Number(funding[1].replace(/,/g, '')) !== amount)
    logger.warn(
      'Funding component differs from both written and numeric principal clauses. Review allocation.',
    )
  const borrower = first.match(
    /between Mortgagor,\s*([A-Z'-]+(?: [A-Z'-]+\.?){1,2})\s*, A SINGLE (?:MAN|WOMAN)\s*,/i,
  )
  if (!borrower || /\b(?:LLC|INC|TRUST|AND|CORP)\b/i.test(borrower[1]))
    throw Error('Unsupported mortgagor clause')
  const note = first.match(/note dated ([a-z]+) (\d{1,2}),? (\d{4})/i)
  const made = first.match(/mortgage is made this (\d+)(?:st|nd|rd|th) day of ([a-z]+),? (\d{4})/i)
  const recording_date = date(stamp[3], stamp[1], stamp[2])
  if (
    !note ||
    !made ||
    date(note[3], note[1], note[2]) !== date(made[3], made[2], made[1]) ||
    date(note[3], note[1], note[2]) > recording_date
  )
    throw invalidSourceRecord;
  const maturity = body.match(/maturity date of this Mortgage shall be the first day of ([A-Z]+),? (\d{4})/i)
  const end_date = maturity ? date(maturity[2], maturity[1], 1) : null
  if (end_date && end_date <= recording_date) throw Error('Invalid maturity')
  const keys = [...body.matchAll(/\bParcel\s*\[?ID\s*#?\s*:?\s*([A-Z0-9]+(?:-[A-Z0-9]+){2})\b/gi)]
  if (keys.length !== (body.match(/\bParcel\b/gi) || []).length || new Set(keys.map((m) => m[1])).size > 1)
    throw Error('Conflicting or incomplete parcel clause')
  const id = keys.length ? parcel(keys[0][1]) : null
  if (/\b(?:PID|APN)\b|property address (?:of|:)\s*\d/i.test(body))
    throw invalidSourceRecord;
  const clause = first.match(
    /which has the address of (([^,]+),\s*([A-Z ]+?),\s*F(?:L(?:ORIDA)?|I)\b(?:\s+(\d{5}))?)\s+(?=OF THE PUBLIC RECORDS|\(herein)/i,
  )
  if (!clause || (body.match(/which has the address of|property address is/gi) || []).length !== 1)
    throw invalidSourceRecord;
  const written = clause[1].replace(/(\d+)°(?= )/g, ordinal).replace(/, FI$/i, ', FL')
  const address = situs(clause[2].replace(/(\d+)°(?= )/g, ordinal), '', clause[3], clause[4])
  const loan = {
    loan_closing_date: null,
    note_amount: null,
    note_rate_percent: null,
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    interest_rate_type: null,
    trustee_name: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
    mortgage_type: 'LocalAgency',
    loan_identifier: '12083:' + stamp[4],
    loan_amount: amount,
    recording_date,
    note_date: date(note[3], note[1], note[2]),
    lender_name: 'MARION COUNTY BOARD OF COUNTY COMMISSIONERS',
    loan_purpose_type: /purchase assistance program/i.test(first) ? 'Purchase' : null,
    lien_priority_type: 'SecondLien',
    borrower_count: 1,
    property_address_as_written: written,
    occupancy: /principal residence/i.test(body) ? 'PrimaryResidence' : null,
    prepayment_penalty_indicator: /a prepayment penalty of/i.test(body) ? true : null,
    end_date,
  }
  return {
    address,
    loan,
    id,
    deed: { deed_type: 'Mortgage', instrument_number: stamp[4], book, page },
    name: borrower[1],
  }
}
function person(first, last, middle = null) {
  const title = (s) => s.toLowerCase().replace(/(^|[-' ])[a-z]/g, (x) => x.toUpperCase())
  return {
    birth_date: null,
    prefix_name: null,
    suffix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
    first_name: title(first),
    last_name: title(last),
    middle_name: middle ? title(middle) : null,
  }
}
async function mapPreparedRecord({ input, readCaptureBytes, ocr, logger, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  if (caps.length !== 1 || caps[0].name !== 'record' || caps[0].request.method !== 'GET')
    throw invalidSourceRecord;
  const request = caps[0].request
  const path = request.url.match(
    /^https:\/\/webapi\.legistar\.com\/v1\/marionfl\/matters\/[1-9]\d*\/attachments\/([1-9]\d*)\/file$/,
  )
  if (!path || path[1] !== input.captures.request_identifier) throw invalidSourceRecord;
  const { loan, deed, id, address, name } = instrument(ocr(readCaptureBytes('record'), { pages: 4 }), logger)

  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.record)
  async function emit(type, row, name = type) {
    await writeJson(name, row)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await emit('normalized_address', address)
  await emit('loan', loan)
  await emit('deed', deed)
  await link('loan_has_deed', 'loan', 'deed')
  await link('loan_has_address', 'loan', 'normalized_address')
  if (id) {
    await emit('parcel', { parcel_identifier: id })
    await link('parcel_has_loan', 'parcel', 'loan')
  }
  const words = name.replace(/\./g, '').split(' ')
  const first = words.shift(),
    last = words.pop()
  await emit('person', person(first, last, words[0]))
  await link('person_has_loan', 'person', 'loan')
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
