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

  if (captures.length !== 1 || !/^instrument-\d{4}-\d{2}-\d{2}-\d+-\d+-\d+$/.test(captures[0].name))
    throw invalidSourceRecord;
  return { entity, link, request, source: captures[0].name }
}


export const config = { timeoutMs: 300000 }

function recording(pages, source, number) {
  const [, date, book, page, end] = /^instrument-(\d{4}-\d{2}-\d{2})-(\d+)-(\d+)-(\d+)$/.exec(source)
  if (pages.length !== Math.min(4, Number(end) - Number(page) + 1) || !pages.length)
    throw Error('Incomplete recording')
  const stamp = /^Filed in JOHNSTON(?: COUNTY)?, NC .{1,110}? Filed (\d{1,2})\/(\d{1,2})\/(\d{4}) .{1,20}? DEED BOOK:? (\d+) PAGE:? (\d+)\s*-\s*(\d+) INSTRUMENT # (\d{10})\b/i
  const stamps = Object.values(pages[0]).map(x => stamp.exec(clean(x))).filter(Boolean)
  if (!stamps.length || stamps.some(([,m,d,y,b,p,e,n]) =>
    [y,m.padStart(2,'0'),d.padStart(2,'0')].join('-') !== date ||
    b !== book || p !== page || e !== end || n !== number))
    throw invalidSourceRecord;
  for (let i = 1; i < pages.length; i++) {
    const headings = Object.values(pages[i]).map(x =>
      /^DEED B(?:OOK)?:? (\d+) P(?:AGE)?:? (\d+)\b/i.exec(clean(x))).filter(Boolean)
    if (!headings.length || headings.some(m => m[1] !== book || +m[2] !== +page+i))
      throw Error('Inconsistent page sequence')
  }
  return { date, book, page }
}

function collateral(text) {
  if (!/property located in the County of Johnston\b/i.test(clean(text)))
    throw invalidSourceRecord;
  const ids = [...text.matchAll(/\b(?:Parcel ID(?: Number)?|Tax Parcel No\.?|APN|PIN)\s*[#:]+\s*([a-z0-9-]+)/gi)]
  if (ids.some(m => !/^\d{2}[A-Z]\d{4,6}[A-Z]?$/.test(m[1])) ||
      new Set(ids.map(m => m[1])).size > 1 || /\blots\s+\d+\s*(?:and|,|&|-)\s*\d+/i.test(text))
    throw Error('Multiple or unverified parcels')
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
      .replace(/ [›,]/g, ',')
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
    /^(?:00000|99999)$/.test(match[7]) ||
    /^(?:0+|NONE|UNKNOWN|TBD|NA|NULL)$/.test(match[5] || '') ||
    [match[3], match[6]].some(
      (v) =>
        /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|UNK|NO ADDRESS|NO SITUS)\b/.test(v) ||
        /^(UNKNOWN|NOT PROVIDED|UNASSIGNED ADDRESS|NOT ASSIGNED|UNNAMED|NO SITUS|NO STREET|NOT APPLICABLE|PENDING|TBA|NONE|NULL|NA|TBD|UNASSIGNED|NO ADDRESS|VACANT|JOHNSTON)$/.test(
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
      county_name: 'Johnston',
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
  const flat = text
    .replace(/\$\s*\*+/g,'$')
    .replace(/(\d),(\d{4})\b/g,'$1, $2')
    .replace(/\s+/g, ' ')
    .replace(/\$\s*\d[\d, ]*\.\s*\d{2}/g, (v) => v.replace(/\s/g, ''))
  const note =
    /(?:promissory note (?:signed by Borrower (?:and |of even ?date herewith or ))?dated |Note \(as defined in this Security Instrument\) dated as of )([A-Za-z]+ \d{1,2},? \d{4})/i.exec(
      flat,
    )
  const maturity = /(?:not later than|which matures on) [_ ]*([a-z]+ (?:\d{1,2}|I),? \d{4})/i.exec(flat)
  if (/ASSIGNMENT OF LEASES AND RENTS/i.test(flat.slice(0, 1500))) throw Error('Commercial deed review required')
  if (/\b(?:MAXIMUM PRINCIPAL|MAXIMUM SECURED|LINE OF CREDIT|CREDIT LIMIT|OPEN.END CREDIT|REVOLVING CREDIT)\b/i.test(flat))
    throw Error('Credit limits are not principal')
  if ((flat.match(/promissory note (?:signed by Borrower (?:and |of even ?date herewith or ))?dated /gi) || []).length !== 1)
    throw invalidSourceRecord;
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

  const borrowerClauses = [...text.matchAll(/\([AB]\)\s*["'#]?Borrower["'t]?\s*is\s+(?:\(are\)\s*)?([\s\S]{2,230}?)(?=\s+currently residing at|\s+Borrower is the trustor)/gi)]
  if (borrowerClauses.length !== 1) throw Error('Ambiguous borrower definitions')
  const clause = borrowerClauses[0][1].trim()
  if (/\b(LLC|INC|CO|TRUST|COMPANY|CORPORATION|ESTATE|TRUSTEE|BANK|HEIRS)\b/i.test(clause))
    throw Error('Unresolved borrower capacity')
  const borrowers = clause
    .replace(/,?\s+an\s+unmarried person/gi,'')
    .replace(/,\s+husband and wife$/i,'')
    .split(/,?\s+and (?:their spouse,\s*)?|\n(?=[A-Z]+ [A-Z]+$)/i)
    .map(v => clean(v).replace(/\.$/,''))
  if (new Set(borrowers).size !== borrowers.length || borrowers.some(v =>
    !/^[A-Z.'-]+(?: [A-Z.'-]+){1,3}$/.test(v) || /\b(AND|MARRIED|PERSON|SPOUSE|UNMARRIED)\b/.test(v)))
    throw Error('Unresolved borrower names')
  const lender = /\([BC]\) ["'#]*Lender["']? is (.{2,120}?) *\.* Lender is /i.exec(flat)?.[1]
  const trustee = /(?:\([CD]\) ["']?Trustee["']?|Lender-Truste["']) is\s+([^\n]+?)(?:\.? Trustee['’]s|\n)/i.exec(text)?.[1]
  if (!lender || !trustee || borrowers.some(b => [clean(lender),clean(trustee)].includes(b)))
    throw Error('Missing or conflicting parties')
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
  const req = request(source)
  const q = req.multiValueQueryString

  const number = helpers.input.captures.request_identifier
  if (!/^\d{10}$/.test(number) || req.method !== 'GET' ||
    req.url !== 'https://erec.johnstonnc.com/recorder/eagleweb/downloads/'+number+'.pdf' ||
    Object.keys(q).length !== 2 || q.parent?.length !== 1 || !/^DOC[A-Z0-9]+$/.test(q.parent[0]) ||
    q.id?.length !== 1 || q.id[0] !== q.parent[0]+'.A0') throw invalidSourceRecord;
  const pages = helpers.ocr(helpers.readCaptureBytes(source), { engines: true, pages: 4 })
  const { date, book, page } = recording(pages, source, number)
  const text = pages.map(pg => pg.vision || pg.tesseract || pg.livetext).join('\n')
  const { id, written, address } = collateral(text)
  const { loan, borrowers } = terms(text)
  const lenders = Object.values(pages[0]).map(x =>
    /\([BC]\) ["'#]*Lender["']? is (.{2,120}?) *\.* Lender is /i.exec(clean(x))?.[1]).filter(Boolean)
  if (new Set(lenders).size>1) {
    const lines = pages.flatMap(p => Object.values(p).flatMap(x => x.split('\n').map(v => clean(v).replace(/\.+$/, ''))))
    const repeated = [...new Set(lenders)].filter(l => lines.includes(l))
    loan.lender_name = repeated.length===1 ? repeated[0] : null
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
      loan_identifier: '37101:' + number,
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
