const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const title = (s) => (s ? s.toLowerCase().replace(/(^|[ '-])[a-z]/g, (c) => c.toUpperCase()) : null)

async function context({ input, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const captures = input.captures.captures
  const request = (name) => captures.find((c) => c.name === name).request
  const key = (name) => 'source_http_request_' + name.replace(/-/g, '_')
  for (const { name, request } of captures) {
    await writeJson(key(name), request)
    await link('source_http_request_has_source_document', key(name), input.capture_documents[name])
  }
  async function entity(type, data, name = type, source = captures[0].name) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, key(source))
    return name
  }

  if (captures.length !== 1 || !/^instrument-\d{4}-\d{2}-\d{2}-\d+-\d+$/.test(captures[0].name))
    throw invalidSourceRecord;
  return { entity, link, request, source: captures[0].name }
}

export const config = { timeoutMs: 300000 }

function stamp(pages, book, page, date, number) {
  if (!pages.length || pages.length > 4) throw Error('Incomplete recorded scan')
  const headers = Object.values(pages[0]).map((v) => clean(v.slice(0, 820)))
  const stampDate = date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4)
  if (
    !headers.some(
      (h) =>
        h.includes('DAVIDSON COUNTY NC') &&
        h.includes('PRESENTED & RECORDED') &&
        h.includes(stampDate) &&
        h.includes(number),
    )
  )
    throw invalidSourceRecord;
  let verified = false
  for (const h of headers) {
    const bk = /BK:\s*DE\s*(\d+)/.exec(h)
    const range = /PG:\s*(\d+)\s*[-–]\s*(\d+)/.exec(h)
    if ((bk && bk[1] !== book) || (range && range[1] !== page))
      throw Error('Incorrect recording book/page')
    if (bk && range && Math.min(4, Number(range[2]) - Number(page) + 1) === pages.length) verified = true
  }
  if (!verified) throw Error('Unverified recording page range')
  for (const [i, pg] of pages.entries()) {
    if (
      !Object.values(pg).some((v) => v.trim().endsWith(number)) ||
      !Object.values(pg).some((v) => new RegExp('Page\\s+' + (i + 1) + '\\s+of\\s+\\d+', 'i').test(v))
    )
      throw Error('Unverified page sequence')
  }
}

function collateral(text) {
  const flat = clean(text)
  const counties = [...flat.matchAll(/PROPERTY LOCATED IN THE COUNTY OF ([A-Z]+)/g)]
  if (!counties.length || counties.some((m) => m[1] !== 'DAVIDSON'))
    throw Error('Missing or conflicting Davidson collateral')
  const ids = [
    ...flat.matchAll(
      /\b(?:PARCEL ID(?: NUMBER\(S\))?|TAX PARCEL NO\.?|APN|PIN)\s*[#:]*\s*([A-Z0-9-]+)(?:\s*[,;\/]?\s*(\d{5,}))?/g,
    ),
  ]
  if (
    ids.some(
      (m) =>
        m[2] ||
        !/^(?:\d{5}[A-Z0-9]{8,11}|\d{2}-\d{3}-[A-Z0-9]-[A-Z0-9]{3}-\d{4}(?:-[A-Z0-9]){0,3})$/.test(
          m[1],
        ) ||
        !/[1-9]/.test(m[1]),
    ) ||
    new Set(ids.map((m) => m[1])).size > 1
  )
    throw Error('Unresolved parcel ID')
  const addresses = text.match(
    /which currently has the address of|Property Address:|commonly known as:/gi,
  )
  const lines = [
    ...text.matchAll(
      /(?:which currently has the address of|Property Address:|commonly known as:)\s*([\s\S]{6,150}?\b(?:NC|North Carolina)\s+\d{5}(?:-\d{4})?)/gi,
    ),
  ].map((m) =>
    m[1]
      .replace(/[\[(](?:Street|City)[\])]/gi, '')
      .replace(/\s+/g, ' ')
      .replace(/ ,/g, ',')
      .trim(),
  )
  if (!lines.length || lines.length !== addresses?.length || new Set(lines.map(clean)).size !== 1)
    throw Error('Missing or conflicting collateral address')
  const suffixes = {
    ST: 'St',
    STREET: 'St',
    AVE: 'Ave',
    AVENUE: 'Ave',
    CT: 'Ct',
    COURT: 'Ct',
    RD: 'Rd',
    ROAD: 'Rd',
    DR: 'Dr',
    DRIVE: 'Dr',
    LN: 'Ln',
    LANE: 'Ln',
    WAY: 'Way',
    TRL: 'Trl',
    TRAIL: 'Trl',
    CIR: 'Cir',
    CIRCLE: 'Cir',
    PL: 'Pl',
    PLACE: 'Pl',
    BLVD: 'Blvd',
    BOULEVARD: 'Blvd',
  }
  const match =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|SE|NW|SW) )?([A-Z0-9' -]+?) (ST|STREET|AVE|AVENUE|CT|COURT|RD|ROAD|DR|DRIVE|LN|LANE|WAY|TRL|TRAIL|CIR|CIRCLE|PL|PLACE|BLVD|BOULEVARD)\.?,? (?:(?:UNIT |APT |#)([A-Z0-9-]+),? )?([A-Z' -]+),? (?:NC|NORTH CAROLINA) (\d{5})(?:-(\d{4}))?$/.exec(
      clean(lines[0]),
    )
  if (
    !match ||
    /\b(?:PO BOX|P O BOX|UNIT|APT|UNKNOWN|VACANT|NONE|NULL|AND|MULTIPLE)\b/.test(match[3]) ||
    !/[A-Z]/.test(match[3]) ||
    /^(?:00000|99999)$/.test(match[7]) ||
    /^(?:0+|NONE|UNKNOWN|TBD|NA|NULL)$/.test(match[5] || '') ||
    [match[3], match[6]].some(
      (v) =>
        /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|UNK|NO ADDRESS|NO SITUS)\b/.test(v) ||
        /^(UNKNOWN|NOT PROVIDED|UNASSIGNED ADDRESS|NOT ASSIGNED|UNNAMED|NO SITUS|NO STREET|NOT APPLICABLE|PENDING|TBA|NONE|NULL|NA|TBD|UNASSIGNED|NO ADDRESS|VACANT|DAVIDSON)$/.test(
          v,
        ),
    ) ||
    /^(UNIT|APT|SUITE|STE|BLDG|LOT|N|S|E|W)\b/.test(match[6])
  )
    throw invalidSourceRecord;
  return {
    id: ids[0]?.[1],
    written: lines[0],
    address: {
      street_number: match[1],
      street_name: match[3],
      street_pre_directional_text: match[2] || null,
      street_post_directional_text: null,
      street_suffix_type: suffixes[match[4]],
      unit_identifier: match[5] || null,
      route_number: null,
      city_name: match[6],
      county_name: 'Davidson',
      state_code: 'NC',
      country_code: 'US',
      postal_code: match[7],
      plus_four_postal_code: match[8] || null,
    },
  }
}

function calendar(value) {
  const parts = /^([A-Za-z]+) (\d{1,2}|I),? (\d{4})$/i.exec(value || '')
  if (!parts) throw Error('Missing note date or maturity')
  const month =
    'jan feb mar apr may jun jul aug sep oct nov dec'
      .split(' ')
      .indexOf(parts[1].slice(0, 3).toLowerCase()) + 1
  const iso =
    parts[3] + '-' + String(month).padStart(2, '0') + '-' + parts[2].replace('I', '1').padStart(2, '0')
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw invalidSourceRecord;
  return iso
}

// Cross-check the original principal. A scan can confuse 3 and 5 even
// when the loan documents are otherwise legible. Ignore recording fees,
// later balances and maximum secured amounts.
function confirmPrincipal(flat, principal) {
  const written = /(?:owes Lender|to pay Lender) ([A-Za-z -]+?) (?:and )?(NO|\d{2})\/100/i.exec(flat)
  const words = written?.[1]
  if (!words) throw Error('No written principal to confirm OCR')
  const small =
    'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
      ' ',
    )
  const tens = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
  let total = 0,
    part = 0
  for (const word of words.toLowerCase().split(/[- ]+/)) {
    if (word === 'and') continue
    if (word === 'million' || word === 'thousand') {
      total += part * (word === 'million' ? 1000000 : 1000)
      part = 0
    } else if (word === 'hundred') part *= 100
    else if (small.includes(word)) part += small.indexOf(word)
    else if (tens.includes(word)) part += tens.indexOf(word) * 10
    else throw Error('Unknown written amount')
  }
  if ((total + part) * 100 + Number(written[2].replace(/NO/i, '0')) !== Math.round(principal * 100))
    throw Error('Written principal conflicts with OCR amount')
}

function terms(text) {
  if (
    !/DEED OF TRUST/i.test(text.slice(0, 1700)) ||
    /(?:MODIFICATION OF|RELEASE OF|ASSIGNMENT OF (?:A )?DEED OF TRUST|SATISFACTION OF|SUBSTITUTION OF TRUSTEE|MODIFICATION AGREEMENT)/i.test(
      text.slice(0, 1200),
    )
  )
    throw invalidSourceRecord;
  const flat = text.replace(/\s+/g, ' ').replace(/\$\s*\d[\d, ]*\.\s*\d{2}/g, (v) => v.replace(/\s/g, ''))
  const note =
    /(?:promissory note (?:signed by Borrower and )?dated |Note \(as defined in this Security Instrument\) dated as of )([A-Za-z]+ \d{1,2},? \d{4})/i.exec(
      flat,
    )
  const maturity = /(?:not later than|which matures on) ([a-z]+ (?:\d{1,2}|I),? \d{4})/i.exec(flat)
  if (/ASSIGNMENT OF LEASES AND RENTS/i.test(flat.slice(0, 1500)))
    throw Error('Unsupported business deed')
  if (/\b(?:LINE OF CREDIT|CREDIT LIMIT|OPEN.END CREDIT|REVOLVING CREDIT)\b/i.test(flat))
    throw Error('Credit limits are not principal')
  const amounts = [...flat.matchAll(/(?:Dollars \(U\.S\. |Note Amount: )\$ *([\d,]+\.\d{2})/gi)].map(
    (m) => Number(m[1].replace(/,/g, '')),
  )
  if (new Set(amounts).size !== 1 || !(amounts[0] > 0))
    throw Error('Missing or conflicting original note amount')
  const principal = amounts[0]
  const explicit = [
    ...flat.matchAll(
      /(?:original principal amount|loan amount|original note amount)\s*(?:of|:)?\s*\$\s*([\d,]+(?:\.\d{2})?)/gi,
    ),
  ]
  if (explicit.some((m) => Number(m[1].replace(/,/g, '')) !== principal))
    throw Error('Conflicting loan principal')
  confirmPrincipal(flat, principal)

  const defs = [
    ...flat.matchAll(/\([AB]\) ["'’]?Borrower["'’]? is (.{2,230}?)\s*,?\s*currently residing at/gi),
  ]
  if (defs.length !== 1 || (flat.match(/\([AB]\) ["'’]?Borrower["'’]? is /gi) || []).length !== 1)
    throw Error('Ambiguous borrower definition')
  const borrowers = defs[0][1]
    .replace(/, (?:wife and husband|husband and wife|a single (?:woman|man)|unmarried);?/gi, '')
    .replace(/ AND spouse, /gi, ' AND ')
    .split(/ AND /i)
  const lender = /\([BC]\) ["']?Lender["']? is (.{2,130}?)\. Lender is /i
    .exec(flat)?.[1]
    ?.replace(/L\.\s*L\.\s*C\./gi, 'L.L.C.')
  const trustee = /\([CD]\) ["']?Trustee["'l]? is\s+([^\n]{2,95}?)(?:\. Trustee['’]s|\.?\n)/i.exec(
    text,
  )?.[1]
  if (
    !lender ||
    !trustee ||
    new Set(borrowers.map(clean)).size !== borrowers.length ||
    borrowers.some(
      (v) =>
        !/^[A-Z.' -]+$/i.test(v) ||
        /\b(?:INC|LLC|BANK|TRUST|TRUSTEE|LTD|COMPANY|CORP|HEIRS|ESTATE|MARRIED|SPOUSE|JR|SR|II|III|IV)\b|L\.L\.C/i.test(
          v,
        ) ||
        [lender, trustee].some(
          (other) => clean(other).replace(/[^A-Z0-9]/g, '') === clean(v).replace(/[^A-Z0-9]/g, ''),
        ),
    )
  )
    throw Error('Ambiguous deed parties')
  const mins = [...flat.matchAll(/\bMIN:?\s*([\d-]{10,})/gi)].map((m) => m[1].replace(/-/g, ''))
  if (new Set(mins).size > 1) throw Error('Conflicting MIN')
  const min = mins[0]
  if (min && !/^\d{18}$/.test(min)) throw Error('Invalid MIN')
  if (
    min &&
    Array.from(min).reduce((sum, c, i) => {
      const digit = Number(c) * (i % 2 ? 1 : 2)
      return sum + (digit > 9 ? digit - 9 : digit)
    }, 0) % 10
  )
    throw Error('Invalid MIN check digit')
  const rider = (label) =>
    new RegExp('(?:^|\\s)[×X☒✓]\\s*' + label + ' RIDER\\b', 'i').test(text) ? true : null
  const loan = {
    loan_amount: principal,
    note_amount: principal,
    note_date: calendar(note?.[1]),
    end_date: maturity ? calendar(maturity[1]) : null,
    lender_name: lender.trim().replace(/, A Corporation$/i, ''),
    trustee_name: trustee.replace(/\.+$/, ''),
    borrower_count: borrowers.length,
    mers_mortgage_identification_number: min || null,
    mortgage_type: /FHA Case No\.|FHA North Carolina Deed of Trust/i.test(flat) ? 'Fha' : null,
    loan_purpose_type: /PURCHASE MONEY DEED OF TRUST/i.test(flat) ? 'Purchase' : null,
    occupancy:
      /Borrower (shall|must) occupy, establish, and use the Property as Borrower's principal residence/i.test(
        flat,
      )
        ? 'PrimaryResidence'
        : null,
    planned_unit_development_rider_indicator: rider('PLANNED UNIT DEVELOPMENT'),
    condominium_rider_indicator: rider('CONDOMINIUM'),
    interest_rate_type: rider('ADJUSTABLE RATE') ? 'Adjustable' : null,
    loan_closing_date: null,
    loan_term_months: null,
    note_rate_percent: null,
    lien_priority_type: null,
    prepayment_penalty_indicator: null,
  }
  return { loan, borrowers }
}

async function mapPreparedRecord(helpers) {
  const { entity, link, request, source } = await context(helpers)
  const [, date, book, page] = source.match(/^instrument-(\d{4}-\d\d-\d\d)-(\d+)-(\d+)$/)
  const number = helpers.input.captures.request_identifier
  const req = request(source)
  const q = req.multiValueQueryString
  if (
    req.method !== 'GET' ||
    req.url !== 'https://www.davidsondeeds.com/view_image.php' ||
    !q ||
    Object.keys(q).length !== 2 ||
    q.type?.length !== 1 ||
    q.type[0] !== 'pdf' ||
    q.file?.length !== 1 ||
    !/^\d+$/.test(q.file[0]) ||
    typeof number !== 'string' ||
    !/^20\d{8}$/.test(number) ||
    !number.startsWith(date.slice(0, 4)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw invalidSourceRecord;
  const bytes = helpers.readCaptureBytes(source)
  if (bytes.subarray(0, 5).toString() !== '%PDF-') throw Error('No recorded PDF')
  const pages = helpers.ocr(bytes, { engines: true, pages: 4 })
  stamp(pages, book, page, date, number)
  const text = pages.map((p) => p.vision || p.tesseract || p.livetext).join('\n')
  const { id, written, address } = collateral(text)
  const { loan, borrowers } = terms(text)
  // Do not emit a principal or a parcel contradicted by a second legible reading.
  if (pages.every((p) => p.livetext)) {
    const second = pages.map((p) => p.livetext).join(' ')
    const labels = [
      ...clean(second).matchAll(
        /\b(?:PARCEL ID(?: NUMBER\(S\))?|TAX PARCEL NO\.?|APN|PIN)\s*[#:]*\s*([A-Z0-9-]+)/g,
      ),
    ]
    if (labels.some((m) => m[1] !== id)) throw invalidSourceRecord;
    const amounts = [...second.matchAll(/Dollars\s+\(U\.S\.\s*\$\s*([\d, ]+\.\s*\d{2})/gi)]
    if (amounts.some((m) => Number(m[1].replace(/[, ]/g, '')) !== loan.loan_amount))
      throw Error('Conflicting OCR principal')
    if (/LINE OF CREDIT|CREDIT LIMIT/i.test(second)) throw Error('Credit line')
  }
  if (
    loan.note_date <= '1900-01-01' ||
    loan.note_date > date ||
    (loan.end_date && loan.end_date <= loan.note_date)
  )
    throw invalidSourceRecord;
  await entity('normalized_address', address)
  if (id) await entity('parcel', { parcel_identifier: id })
  await entity(
    'deed',
    { instrument_number: number, book, page, deed_type: 'Deed of Trust' },
    'deed',
    source,
  )
  await entity(
    'loan',
    {
      ...loan,
      loan_identifier: '37057:' + number,
      recording_date: date,
      property_address_as_written: written,
    },
    'loan',
    source,
  )
  if (id) await link('parcel_has_loan', 'parcel', 'loan')
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_deed', 'loan', 'deed')
  for (const [i, name] of borrowers.entries()) {
    const parts = name.replace(/\./g, '').split(' ').map(title)
    if (parts.length < 2 || parts.length > 5) throw Error('Unresolved borrower name')
    const person = await entity(
      'person',
      {
        first_name: parts.shift(),
        last_name: parts.pop(),
        middle_name: parts.join(' ') || null,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
      'person_' + i,
      source,
    )
    await link('person_has_loan', person, 'loan')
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
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
