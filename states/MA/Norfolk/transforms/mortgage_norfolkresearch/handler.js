const norm = (s) =>
  String(s ?? '')
    .trim()
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  LN: 'Ln',
  LANE: 'Ln',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  ST: 'St',
  STREET: 'St',
  TRL: 'Trl',
  TRAIL: 'Trl',
  PL: 'Pl',
  PLACE: 'Pl',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  TER: 'Ter',
  RUN: 'Run',
  LOOP: 'Loop',
  XING: 'Xing',
  TR: 'Trl',
  PASS: 'Pass',
  ALY: 'Aly',
  PATH: 'Path',
  WALK: 'Walk',
  CV: 'Cv',
  PT: 'Pt',
  BND: 'Bnd',
}
function siteAddress(raw) {
  if (typeof raw !== 'string') throw Error('Expected a site street')
  const line = norm(raw)
  const unit = line.match(/,? (?:APT|UNIT|STE|SUITE|#) *([A-Z0-9-]+)$/)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const street_post_directional_text = dir(parts.at(-1))
  if (street_post_directional_text) parts.pop()
  const route = /^(?:US |MA )?(?:HWY|HIGHWAY) ([1-9]\d{0,3}[A-Z]?)$/.exec(
    parts.join(' '),
  )
  const street_suffix_type = route ? null : suffix[parts.pop()]
  const street_pre_directional_text = parts.length > 1 ? dir(parts[0]) : null
  if (street_pre_directional_text) parts.shift()
  const street_name = parts.join(' ')
  if (
    !route &&
    parts
      .slice(0, -1)
      .some((word, i) => suffix[word] && /^\d/.test(parts[i + 1]))
  )
    throw Error('Multiple numbered streets')
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(street_number) ||
    (!route && !street_suffix_type) ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    /\b(?:NOT APPLICABLE|PENDING|NOT SET|ADDRESS UNKNOWN|UNDEFINED|UNDEVELOPED|NO NAME|UNASSIGNED|NOT KNOWN|NO SITE|NONUMBER|UNSPECIFIED|INVALID|TEST|UNKNOWN|UNK|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:UNKNOWN|NONE|NULL|TBD|0+|NA|UNASSIGNED|N-A)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'MA',
    county_name: 'Norfolk',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_pre_directional_text,
    street_post_directional_text,
    street_suffix_type,
    unit_identifier: unit?.[1] || null,
    route_number: route?.[1] || null,
  }
}

function writtenAmount(text) {
  const small =
    'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
      ' ',
    )
  const tens =
    'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
  let total = 0,
    part = 0
  for (const word of text.toLowerCase().split(/[ -]+/)) {
    if (small.includes(word)) part += small.indexOf(word)
    else if (tens.includes(word)) part += 10 * tens.indexOf(word)
    else if (word === 'hundred') part *= 100
    else if (word === 'million' || word === 'thousand') {
      total += part * (word === 'million' ? 1000000 : 1000)
      part = 0
    } else if (word !== 'and') throw Error('Unrecognized principal wording')
  }
  return total + part
}
const unresolvedPrincipal = Symbol('unresolvedPrincipal')
function only(text, re, label, failure) {
  const hits = [...text.matchAll(re)]
  if (hits.length !== 1) throw failure ?? Error('Missing or conflicting ' + label)
  return hits[0]
}
function calendar(raw) {
  const months =
    'january february march april may june july august september october november december'.split(
      ' ',
    )
  const [name, d, y] = raw.toLowerCase().replace(',', '').split(' ')
  const result =
    y +
    '-' +
    String(months.indexOf(name) + 1).padStart(2, '0') +
    '-' +
    d.padStart(2, '0')
  if (
    !Number.isFinite(Date.parse(result)) ||
    new Date(result).toISOString().slice(0, 10) !== result
  )
    throw invalidSourceRecord;
  return result
}
function note(text) {
  if (
    /line of credit|credit (?:line|limit|ceiling)|maximum (?:lien|principal|credit|amount)|revolving|open.end (?:mortgage|credit)|HELOC/i.test(
      text,
    )
  )
    throw invalidSourceRecord;
  const dated = only(
    text,
    /promissory note (?:signed by Borrower and )?dated ([a-z]+ \d{1,2}, \d{4})/gi,
    'note date',
  )
  const note_date = calendar(dated[1])
  const end_date = calendar(
    only(
      text,
      /in full not later than ([a-z]+ (?:\d{1,2}|I), \d{4})/gi,
      'maturity date',
    )[1].replace(' I,', ' 1,'),
  )
  // The numeric amount must belong to the payment promise and agree with the written sum.
  const sum = only(
    text,
    /(?:owes Lender|t[oe] pay Lender) ([A-Z -]{3,170}?) AND (?:(?:NO|00)\/100[ *+=:\-]{0,190}|\*{4,190} )Dollars [({]U\.S[.,] \$\s*((?:\d{1,3}(?:,\d{3})+|\d+)\.00)\s*[)}j]?\s*plus interest/gi,
    'principal',
    unresolvedPrincipal,
  )
  const principal = Number(sum[2].replace(/,/g, ''))
  if (
    sum.index < dated.index ||
    !Number.isSafeInteger(principal) ||
    principal <= 0 ||
    writtenAmount(sum[1].replace(/HIUNDRED/gi, 'HUNDRED')) !== principal ||
    end_date <= note_date
  )
    throw Error('Conflicting note principal or dates')
  for (const m of text.matchAll(
    /(?:(?:original )?principal(?: amount| sum)?(?: of)?[: ]*(?:U\.?S\.?)?|Dollars\s*[({]U\.S[.,])\s*\$\s*(\d[\d,]*(?:\.\d+)?)/gi,
  )) {
    if (Number(m[1].replace(/,/g, '')) !== principal)
      throw Error('Conflicting principal amounts')
  }
  return { note_date, end_date, note_amount: principal, loan_amount: principal }
}
function minNumber(text) {
  const matches = [...text.matchAll(/(?:\b|_)M[IT]N:?\s*([\d -]{18,23})\b/g)]
  if (new Set(matches.map((m) => m[1].replace(/\D/g, ''))).size > 1)
    throw Error('Conflicting MERS IDs')
  const m = matches[0]
  if (!m || !/MERS (?:PHONE|is)/i.test(text)) return null
  const digits = m[1].replace(/\D/g, '')
  const sum = [...digits].reverse().reduce((n, c, i) => {
    const d = +c * (1 + (i % 2))
    return n + (d > 9 ? d - 9 : d)
  }, 0)
  return digits.length === 18 && sum % 10 === 0 ? digits : null
}
function collateral(text) {
  if (!/property located in the (?:County )?of Nor\s?folk\b/i.test(text))
    throw invalidSourceRecord;
  const line = only(
    text,
    /which currently has the address of (.{5,170}?)\s*\(["'“‘]?Property Address/gi,
    'mortgaged address',
  )[1]
    .replace(/\[(?:Stree[tl]|Ci[tl]y)\]/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  const split =
    /^(.+?\b(?:Rd|Road|St|Street|Ct|Court|Ave|Avenue|Dr|Drive|Ln|Lane|Pkwy|Parkway|Cir|Circle|Blvd|Loop|Way|Pl|Place|Path|Trl)\.?(?: [NSEW])?(?:,? (?:Unit|Apt|#) *[A-Z0-9-]+)?),? ([a-z '-]+?),? (?:Massachusetts|MA) (0(?:1[57]|2[0134])\d\d)(?:-(\d{4}))?$/i
  function parse(raw) {
    const m = split.exec(raw)
    if (
      !m ||
      /\b(?:UNKNOWN|UNNAMED|NONE|TBD|UNASSIGNED|N A|NA|PENDING|NULL|UNAVAILABLE)\b/i.test(
        m[2],
      )
    )
      throw Error('Invalid property address')
    return {
      ...siteAddress(m[1]),
      city_name: norm(m[2]),
      postal_code: m[3],
      plus_four_postal_code: m[4] || null,
    }
  }
  const address = parse(line)
  for (const m of text.matchAll(
    /Property Address: (.{5,120}?\bMA \d{5}(?:-\d{4})?)\b/gi,
  )) {
    const header = parse(m[1])
    if (
      Object.keys(address).some(
        (k) =>
          address[k] !== header[k] &&
          (k !== 'plus_four_postal_code' || (address[k] && header[k])),
      )
    )
      throw invalidSourceRecord;
    if (header.plus_four_postal_code)
      address.plus_four_postal_code = header.plus_four_postal_code
  }
  for (const m of text.matchAll(
    /(?:designated as|known as) Unit #?([A-Z0-9-]+)\b/gi,
  ))
    if (norm(m[1]) !== address.unit_identifier)
      throw invalidSourceRecord;
  const keys = new Set()
  for (const m of text.matchAll(
    /\b(?:APN|PIN|Parcel ID Number)\s*#?:\s*((?:\d+\s*\/\s*)+\d+\s*\/?|\d+(?:-\d+)+)\s*(?=which currently|DEFINITIONS)/gi,
  )) {
    const key = m[1].replace(/\s+/g, '')
    if (!/[1-9]/.test(key)) throw Error('Invalid parcel')
    // A single leading glyph can be the letter I or the digit 1 on the scan.
    if (!/^[1I]-/.test(key)) keys.add(key)
  }
  if (
    keys.size > 1 ||
    /\b(?:APN|PIN|Parcel ID Number)\s*#?:\s*\d[\d\s/-]*(?:,|and|&)\s*\d/i.test(
      text,
    )
  )
    throw invalidSourceRecord;
  return { line, address, parcel: [...keys][0] }
}
function parties(text) {
  const lender = only(
    text,
    /["“]Lender["”] is (.{2,110}?)[.,]? Lender is (?:a|an) /gi,
    'lender definition',
  )[1].replace(/\. (LLC|LP|LLP)$/i, ', $1')
  if (
    !/^[a-z0-9 .,&'-]+$/i.test(lender) ||
    /^(?:unknown|none|n\/a|tbd)$/i.test(lender)
  )
    throw Error('Missing lender')
  const value = only(
    text,
    /\(A\) ["“]?Borrow[ea]r["”]? is (.{2,240}?) (?:currently residing|Borrower is the mortgagor)/gi,
    'borrower definition',
  )[1]
    .replace(
      /,? (?:husband and wife|wife and husband|individually|a single (?:woman|man)|an unmarried (?:woman|man)|joint tenants)(?: as tenants by the entirety)?,?$/i,
      '',
    )
    .replace(/,$/, '')
  if (
    !/Borrower is the mortgagor/i.test(text) ||
    norm(lender) === norm(value) ||
    /\b(?:LLC|INC|TRUST|TRUSTEE|COMPANY|LENDER|MERS|BANK|CORP|NOMINEE|AGENT|ESTATE|LP|LLP|LTD)\b/i.test(
      value,
    )
  )
    throw Error('Unresolved mortgagor')
  const names = value.split(/ and /i)
  const title = (s) => s[0].toUpperCase() + s.slice(1).toLowerCase()
  const people = names.map((name) => {
    const parts = name
      .replace(/ who acquired title as [A-Z. '-]+$/i, '')
      .split(' ')
    const suffix = /^(?:JR|SR)\.?$/i.test(parts.at(-1))
      ? title(parts.pop().replace('.', '')) + '.'
      : null
    if (
      parts.length < 2 ||
      parts.length > 3 ||
      !parts.every((x) => /^[A-Z]+(?:[-'][A-Z]+)*$|^[A-Z]\.$/i.test(x)) ||
      parts.some((x) =>
        /^(?:AND|ET|AL|AKA|SPOUSE|UNKNOWN|NONE|TBD|NULL|III|II)$/i.test(x),
      )
    )
      throw Error('Unresolved borrower name')
    return {
      first_name: title(parts[0]),
      last_name: parts.at(-1).split('-').map(title).join('-'),
      middle_name: parts.length === 3 ? title(parts[1]) : null,
      suffix_name: suffix,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    }
  })
  if (new Set(people.map((x) => JSON.stringify(x))).size !== people.length)
    throw Error('Duplicate borrower')
  return { lender, people }
}
async function mapPreparedRecord({
  input,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  const refs = /^scan-(\d+)-(\d+)-(\d+)-1$/.exec(captures[0]?.name)
  if (
    !refs ||
    captures.length !== Math.min(4, +refs[3]) ||
    new Set(captures.map((c) => c.request.url)).size !== captures.length
  )
    throw invalidSourceRecord;
  const [, book, page, total] = refs
  const id = input.captures.request_identifier
  const pages = [],
    alternative = []
  for (const [i, c] of captures.entries()) {
    if (
      c.name !== 'scan-' + book + '-' + page + '-' + total + '-' + (i + 1) ||
      c.type !== 'pdf' ||
      c.request.method !== 'GET' ||
      !/^https:\/\/www\.norfolkresearch\.org\/WwwImg\/[A-Za-z0-9]+\.PDF$/i.test(
        c.request.url,
      )
    )
      throw Error('Unexpected recorded page')
    const bytes = await readCaptureBytes(c.name)
    if (bytes.subarray(0, 5).toString() !== '%PDF-')
      throw Error('Original page required')
    const pageText = ocr(bytes, { pages: 1, engines: true })[0]
    const text = (pageText.vision ?? pageText.tesseract ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    alternative.push((pageText.livetext || '').replace(/\s+/g, ' ').trim())
    const stamp = /^Bk\s*(\d+) Pg\s*(\d+) #\s*(\d+)\b/i.exec(text)
    if (
      !stamp ||
      stamp[1] !== book ||
      +stamp[2] !== Number(page) + i ||
      stamp[3] !== id
    )
      throw invalidSourceRecord;
    pages.push(text)
  }
  const rec = /^Bk\s*\d+ Pg\s*\d+ #\s*\d+ (\d\d)-(\d\d)-(\d{4}) @/i.exec(
    pages[0],
  )
  if (!rec || !/NORFOLK COUNTY REGISTRY OF DEEDS/i.test(pages[0]))
    throw invalidSourceRecord;
  const recording_date = rec[3] + '-' + rec[1] + '-' + rec[2]
  if (
    !Number.isFinite(Date.parse(recording_date)) ||
    new Date(recording_date).toISOString().slice(0, 10) !== recording_date
  )
    throw invalidSourceRecord;
  const text = pages.join(' ')
  if (
    !/\bMORTGAGE\b/i.test(text) ||
    !/Form 3022\b/i.test(text) ||
    !/DEFINITIONS/.test(text)
  )
    throw Error('Expected Massachusetts uniform mortgage')
  const normalizeAmounts = (t) =>
    t
      .replace(/(\d)([,.]) +(?=\d{2,3}\b)/g, '$1$2')
      .replace(/in full not fater than/gi, 'in full not later than')
  const primary = normalizeAmounts(text)
  const second = normalizeAmounts(alternative.join(' '))
  let terms
  try {
    terms = note(primary)
  } catch (error) {
    // A second reading may resolve illegible wording only when the primary
    // reading also has the identical numeric promise and both note dates.
    if (error !== unresolvedPrincipal || !second.trim())
      throw error
    terms = note(second)
    const promise = only(
      primary,
      /Dollars [({]U\.S[.,] \$\s*([\d,]+\.00)\s*[)}]?\s*plus interest/gi,
      'numeric principal',
    )
    const date = only(
      primary,
      /promissory note dated ([a-z]+ \d{1,2}, \d{4})/gi,
      'note date',
    )
    const end = only(
      primary,
      /in full not later than ([a-z]+ \d{1,2}, \d{4})/gi,
      'end date',
    )
    if (
      Number(promise[1].replace(/,/g, '')) !== terms.loan_amount ||
      calendar(date[1]) !== terms.note_date ||
      calendar(end[1]) !== terms.end_date
    )
      throw Error('Conflicting OCR readings')
  }
  for (const reading of [primary, second]) {
    for (const amount of reading.matchAll(
      /(?:Dollars [({]U\.S[.,]|principal (?:amount|sum)(?: of)?)\s*\$\s*([\d,]+\.\d\d)/gi,
    )) {
      if (Number(amount[1].replace(/,/g, '')) !== terms.loan_amount)
        throw invalidSourceRecord;
    }
  }
  const min = minNumber(text),
    altMin = minNumber(second)
  if (min && altMin && min !== altMin) throw Error('Conflicting MIN readings')
  if (terms.note_date > recording_date) throw Error('Note postdates recording')
  for (const m of text.matchAll(
    /Security Instrument[”"'] means this document,? which is da[tl]ed ([a-z]+ \d{1,2}, \d{4})/gi,
  ))
    if (calendar(m[1]) !== terms.note_date)
      throw Error('Conflicting signing date')
  const { address, line, parcel } = collateral(text)
  const { lender, people } = parties(text)
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  const sources = []
  for (const [i, c] of captures.entries()) {
    const key = 'source_http_request_scan_' + (i + 1)
    sources.push(key)
    await writeJson(key, c.request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[c.name],
    )
  }
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    for (const source of sources)
      await link(type + '_has_source_http_request', key, source)
  }
  // The marked X also appears as a star on ICE's check-box line.
  // Require a second distinct marked option before treating that glyph as checked.
  const riderLine =
    /check box as applicable\]: (.{1,330}?) \([A-Z]\) ["“]Security Instrument/i.exec(
      text,
    )?.[1] || ''
  const rider = (label) => {
    if (
      new RegExp('(?:^| )(?:\\[[xX]\\]|×|☒) ' + label + ' Rider', 'i').test(
        riderLine,
      )
    )
      return true
    if (
      new RegExp('(?:^| )\\* ' + label + ' Rider', 'i').test(riderLine) &&
      riderLine.includes('× Other(s)')
    )
      return true
    return new RegExp('(?:^| )(?:\\[ *\\]|☐) ' + label + ' Rider', 'i').test(
      riderLine,
    )
      ? false
      : null
  }
  await emit('loan', {
    loan_identifier: '25021:' + id,
    recording_date,
    ...terms,
    lender_name: lender,
    borrower_count: people.length,
    property_address_as_written: line,
    mers_mortgage_identification_number: min || altMin,
    mortgage_type:
      /Modi[a-z]+ for FHA\b/i.test(text) && /FHA Case No/i.test(text)
        ? 'Fha'
        : null,
    occupancy: null,
    planned_unit_development_rider_indicator: rider('Planned Unit Development'),
    condominium_rider_indicator: rider('Condominium'),
    interest_rate_type: rider('Adjustable Rate') ? 'Adjustable' : null,
    note_rate_percent: null,
    lien_priority_type: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    prepayment_penalty_indicator: null,
    loan_term_months: null,
    trustee_name: null,
  })
  await emit('deed', {
    book,
    page,
    instrument_number: id,
    deed_type: 'Mortgage',
  })
  await link('loan_has_deed', 'loan', 'deed')
  await emit('normalized_address', address)
  await link('loan_has_address', 'loan', 'normalized_address')
  if (parcel) {
    await emit('parcel', { parcel_identifier: parcel })
    await link('parcel_has_loan', 'parcel', 'loan')
  }
  for (const [i, person] of people.entries()) {
    const key = 'person_borrower_' + (i + 1)
    await emit('person', person, key)
    await link('person_has_loan', key, 'loan')
  }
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
    if (error === unresolvedPrincipal) return context.reject('UNRESOLVED_PRINCIPAL')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
