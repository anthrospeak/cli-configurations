import * as cheerio from 'cheerio'

export const config = { timeoutMs: 300000 }
const base = 'https://mclennancountytx-web.tylerhost.net/web/'
const clean = (s) => s.trim().replace(/\s+/g, ' ')
const plain = (s) => s.normalize('NFKD').replace(/\p{M}/gu, '')
const upper = (s) => clean(plain(s)).toUpperCase()
const key = (s) => upper(s).replace(/[^A-Z0-9]/g, '')

function unique(values, label, required = false) {
  const distinct = new Set(values.filter(Boolean))
  if (distinct.size > 1 || (required && !distinct.size)) throw Error('Missing or conflicting ' + label)
  return [...distinct][0] ?? null
}

function checkDetail(manifest, html) {
  const entries = manifest.captures
  const detail = entries.find((c) => c.name === 'detail')?.request
  const scan = entries.find((c) => c.name === 'document')?.request
  const file = scan?.url?.match(/\/servepdf\/DEGRADED-(DOC(?:\d+S\d+|C\d+))\.1\.pdf\/(\d{10})\.pdf$/)
  if (
    JSON.stringify(scan?.multiValueQueryString) !==
      JSON.stringify({ index: ['1'], allowDownload: ['true'], allowPrint: ['true'] }) ||
    Object.keys(detail?.multiValueQueryString ?? {}).length !== 1 ||
    manifest.sourceUrl !== detail?.url + '?search=DOCSEARCH402S1' ||
    entries.length !== 2 ||
    !file ||
    detail?.method !== 'GET' ||
    scan.method !== 'GET' ||
    detail.url !== base + 'document/' + file[1] ||
    detail.multiValueQueryString?.search?.join() !== 'DOCSEARCH402S1' ||
    scan.url !== base + 'document' + file[0] ||
    manifest.request_identifier !== 'mclennan-or:' + file[2]
  )
    throw invalidSourceRecord;
  const $ = cheerio.load(html)
  $('script, style').remove()
  const text = clean($('body').text())
  const m = text.match(
    /Document Type DEED OF TRUST Document Number: (\d+) Recording Date: (\d\d)\/(\d\d)\/(\d{4}) (\d{1,2}:\d\d:\d\d [AP]M) Recording Fee:/,
  )
  if (
    !m ||
    m[1] !== file[2] ||
    (text.match(/Document Number:/g) ?? []).length !== 1 ||
    !html.includes('/document-image-pdfjs/' + file[1] + '/' + m[1] + '.pdf?allowDownload=true&index=1')
  )
    throw invalidSourceRecord;
  const date = [m[4], m[2], m[3]].join('-')
  if (new Date(date).toISOString().slice(0, 10) !== date) throw invalidSourceRecord;
  if ((text.match(/Recording Date:/g) ?? []).length !== 1) throw invalidSourceRecord;
  const grantors = text.match(/Grantor: (.+?) Grantee:/)?.[1] ?? ''
  const grantees = text.match(/Grantee: (.+?) (?:Legal |Purchase)/)?.[1] ?? ''
  return { number: m[1], date, time: m[5], grantors, grantees }
}

function dateValue(value) {
  const month =
    'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'
      .split(' ')
      .indexOf(upper(value[1])) + 1
  const iso = [value[3], String(month).padStart(2, '0'), value[2].padStart(2, '0')].join('-')
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw invalidSourceRecord;
  return iso
}

function validMin(value) {
  if (!/^\d{18}$/.test(value)) return false
  return (
    [...value].reduce((sum, d, i) => {
      const n = Number(d) * (i % 2 ? 1 : 2)
      return sum + (n > 9 ? n - 9 : n)
    }, 0) %
      10 ===
    0
  )
}

// Uniform security instruments print the amount in words and figures in
// the definition of the Note. Require agreement and check the whole window.
function principal(texts) {
  const small =
    'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split(
      ' ',
    )
  const tens = 'ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ')
  const amounts = []
  for (const text of texts) {
    const clauses = [
      ...text.matchAll(
        /signed the Note to pay Lender (.{5,280}?) Dollars \(U\.S\. \$\s*([\d, ]+\.\s*\d\d)(?!\d)/gi,
      ),
    ]
    if (clauses.length > 1 || (text.match(/signed the Note to pay Lender/gi) ?? []).length > 1)
      throw Error('Multiple note clauses')
    for (const [, words, figure] of clauses) {
      const digits = figure.replace(/ /g, '')
      if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)\.\d\d$/.test(digits)) throw Error('Malformed principal')
      const cents = words.match(/(?:NO|\d\d)\s*\/\s*100[ *T]*$/i)
      let total = 0
      let block = 0
      for (const token of upper(words.slice(0, cents?.index)).split(/[ -]+/)) {
        if (token === 'AND' || token === '&') continue
        if (small.includes(token)) block += small.indexOf(token)
        else if (tens.includes(token)) block += 10 * tens.indexOf(token)
        else if (token === 'HUNDRED') block *= 100
        else if (token === 'THOUSAND' || token === 'MILLION') {
          total += block * (token === 'THOUSAND' ? 1000 : 1000000)
          block = 0
        } else throw Error('Unreadable note amount in words')
      }
      const value = Number(digits.replace(/,/g, ''))
      const stated = total + block + (Number(cents?.[0].slice(0, 2)) || 0) / 100
      if (value <= 0 || value !== stated) throw Error('Written and numeric principal disagree')
      amounts.push(value)
    }
    for (const m of text.matchAll(
      /\b(?:principal (?:sum|amount)|loan amount|note amount|borrower owes)\b[^$]{0,100}\$\s*([\d,]+(?:\.\d\d)?)/gi,
    ))
      if (!clauses.length || Number(m[1].replace(/,/g, '')) !== amounts.at(-1))
        throw Error('Additional principal requires review')
  }
  return unique(amounts, 'note principal', true)
}

function parseSite(raw) {
  const line = raw
    .replace(/\[Street\]\s*\[City\]/gi, ',')
    .replace(/\[Street\]/gi, ',')
    .replace(/\[City\]/gi, ',')
    .replace(/\s*,\s*/g, ', ')
    .replace(/Texas \/ (?=\d{5})/i, 'Texas ')
  const parts = line.match(/^([^,]+), ([A-Z '-]+?),? (Texas|TX) (\d{5})(?:-(\d{4}))?$/i)
  if (
    !parts ||
    /\b(?:UNKNOWN|UNADDRESSED|REDACTED|UNASSIGNED|NA|N A|TBA|NO NAME|UNLISTED|UNLOCATED|PENDING|UNDEVELOPED|NOT AVAILABLE|NOT APPLICABLE|MULTIPLE|VARIOUS|PO BOX|P O BOX|X+|NONE|TBD|UNAVAILABLE|NULL|VACANT|NO ADDRESS|UNNAMED|UNDETERMINED|NOT ASSIGNED|PLACEHOLDER)\b/i.test(
      line,
    ) ||
    !/^76\d{3}$/.test(parts[4]) ||
    /\b(?:APT|UNIT|SUITE|STE)\b/i.test(parts[2])
  )
    throw invalidSourceRecord;
  const words = upper(parts[1])
    .replace(/\.(?= |$)/g, '')
    .split(' ')
  const number = words.shift()
  const unit = /^(?:APT|UNIT|STE|SUITE|#)$/.test(words.at(-2)) ? words.splice(-2)[1] : null
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = direction.test(words[0]) ? words.shift() : null
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const suffixes = {
    CIR: 'Cir',
    CIRCLE: 'Cir',
    SPUR: 'Spur',
    LN: 'Ln',
    LANE: 'Ln',
    DR: 'Dr',
    DRIVE: 'Dr',
    RD: 'Rd',
    ROAD: 'Rd',
    ST: 'St',
    STREET: 'St',
    WAY: 'Way',
    CV: 'Cv',
    COVE: 'Cv',
    PL: 'Pl',
    PLACE: 'Pl',
    CT: 'Ct',
    COURT: 'Ct',
    TRL: 'Trl',
    TRAIL: 'Trl',
    BLVD: 'Blvd',
    AVE: 'Ave',
    LOOP: 'Loop',
    BND: 'Bnd',
    PKWY: 'Pkwy',
    PASS: 'Pass',
    TER: 'Ter',
  }
  const suffix = suffixes[words.at(-1)] ?? null
  if (suffix) words.pop()
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !words.length ||
    words.some((w) => !/^[A-Z'-]+$/.test(w) || /^(?:APT|UNIT|STE|SUITE|BLDG|LOT|AND|UNKNOWN)$/.test(w)) ||
    (unit && (!/^[A-Z0-9-]+$/.test(unit) || /^0+$/.test(unit)))
  )
    throw invalidSourceRecord;
  return {
    written: line,
    address: {
      country_code: 'US',
      state_code: 'TX',
      county_name: 'McLennan',
      city_name: upper(parts[2]),
      postal_code: parts[4],
      plus_four_postal_code: parts[5] ?? null,
      street_number: number,
      street_pre_directional_text: pre,
      street_post_directional_text: post,
      street_suffix_type: suffix,
      street_name: words.join(' '),
      unit_identifier: unit,
      route_number: null,
    },
  }
}

function collateral(texts) {
  const addresses = []
  const written = []
  for (const text of texts) {
    if (/\b(?:condominium unit|multiple parcels|tract (?:2|two))\b/i.test(text))
      throw invalidSourceRecord;
    for (const m of text.matchAll(/property located in (?:the )?County of ([a-z]+)/gi))
      if (upper(m[1]) !== 'MCLENNAN') throw Error('Conflicting property county')
    const matches = [
      ...text.matchAll(/\bhas the address of (.{4,175}?)\s*\([*'"“ ]*Property Address[®it"”']?\s*\)/gi),
    ]
    if (
      matches.length !== (text.match(/has the address of/gi) ?? []).length ||
      /\bProperty Address\s*[:#]|commonly known as\s*[:#]?\s*\d/i.test(text)
    )
      throw invalidSourceRecord;
    for (const m of matches) {
      const { address, written: line } = parseSite(m[1])
      addresses.push(JSON.stringify(address))
      written.push(line)
    }
  }
  if (
    !texts.some((t) =>
      /property located in the County of McLennan\b|\bMcLennan County, Texas.{0,250}has the address of/i.test(
        t,
      ),
    )
  )
    throw invalidSourceRecord;
  return { address: JSON.parse(unique(addresses, 'property address', true)), written: written[0] }
}

function borrowers(lines, index, lender) {
  const definitions = lines.flatMap((t) => [
    ...clean(t).matchAll(
      /\(A\) ["'“]?Borrower["”']{0,2}\s+is\s+(.{2,180}?)(?=,? currently residing|\.? Borrower is the grantor)/gi,
    ),
  ])
  const names = definitions.map((m) =>
    upper(m[1]).replace(/, (?:AN? )?(?:UNMARRIED|MARRIED|SINGLE) (?:MAN|WOMAN),?/g, ''),
  )
  if (!names.length || new Set(names.map(key)).size !== 1) return []
  return namedBorrowers(names[0], index, lender)
}

function namedBorrowers(name, index, lender) {
  const raw = upper(name)
  if (!raw) return []
  if (
    /\b(?:LLC|INC|LP|LTD|COMPANY|CORPORATION|BANK|TRUST|TRUSTEE|MERS|NOMINEE|SERVICER|LENDER)\b/.test(raw)
  ) {
    if (
      !/^[A-Z0-9 .'&-]+,? (?:LLC|INC|LP|LTD|CORPORATION)\.?$/.test(raw) ||
      /\b(?:BANK|TRUST|TRUSTEE|MERS|NOMINEE|SERVICER|LENDER|AND)\b/.test(raw) ||
      key(index.grantors) !== key(raw) ||
      key(index.grantees).includes(key(raw)) ||
      key(lender) === key(raw)
    )
      return []
    return [{ type: 'company', data: { name: raw, sunbiz_document_number: null } }]
  }
  // Joining spouses are not necessarily borrowers. A security instrument
  // alone also cannot establish how many people signed the Note.
  const names = raw.replace(
    /, (?:AS A SINGLE PERSON|A MARRIED COUPLE|MARRIED TO EACH OTHER|HUSBAND AND WIFE|A MARRIED (?:MAN|WOMAN), JOINED BY (?:HIS|HER) SPOUSE .+)$/,
    '',
  )
  const parties = []
  for (const name of names.split(' AND ')) {
    const words = name.split(' ')
    if (words.length < 2 || words.length > 4 || words.some((w) => !/^[A-Z]+(?:[-'][A-Z]+)*$/.test(w)))
      continue
    const last = words.pop()
    if (!key(index.grantors).includes(key(last + ' ' + words.join(' ')))) continue
    // The person schema requires lower case after the initial in each name part.
    const title = (s) => s.toLowerCase().replace(/(^|[-' ])[a-z]/g, (m) => m.toUpperCase())
    parties.push({
      type: 'person',
      data: {
        first_name: title(words.shift()),
        last_name: title(last),
        middle_name: words.length ? title(words.join(' ')) : null,
        suffix_name: null,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    })
  }
  return parties
}

async function mapPreparedRecord({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const index = checkDetail(input.captures, await readCapture('detail'))
  const pages = ocr(readCaptureBytes('document'), { engines: true, pages: 4 })
  if (!pages.length || pages.length > 4) throw Error('Missing recorded pages')
  const lines = ['vision', 'livetext', 'tesseract']
    .filter((k) => pages.every((p) => typeof p[k] === 'string'))
    .map((k) => plain(pages.map((p) => p[k]).join('\n')))
  const texts = lines.map(clean)
  const stamps = []
  for (const [i, page] of pages.entries()) {
    let matched = false
    for (const value of Object.values(page)) {
      if (typeof value !== 'string') continue
      const header = clean(value).slice(0, 230)
      const pattern =
        /(\d{10}) (DT )?(\d\d)\/(\d\d)\/(\d{4}) (\d\d?:\d\d:\d\d [AP]M) (?:Total Pages: |Page (\d+) of )(\d+)/gi
      for (const m of header.matchAll(pattern)) {
        if (
          m[1] !== index.number ||
          [m[5], m[3], m[4]].join('-') !== index.date ||
          m[6] !== index.time ||
          (i ? +m[7] !== i + 1 : m[7] || !/County Clerk - McLennan County, TX/i.test(header))
        )
          throw invalidSourceRecord;
        if (i || m[2]) matched = true
        stamps.push(m[8])
      }
    }
    if (!matched) throw Error('Missing recorder stamp')
  }
  if (pages.length !== Math.min(4, Number(unique(stamps, 'recorded page count', true))))
    throw Error('Incomplete recorded pages')
  if (
    texts.some((t) =>
      /\b(?:line of credit|credit limit|revolving|maximum (?:principal|loan|credit)|credit line|home equity conversion|cross-collateralization)\b/i.test(
        t,
      ),
    )
  )
    throw Error('Credit facility or cross-collateralization cannot establish principal')
  if (
    !lines.some((t) => /^(?:PURCHASE MONEY )?DEED OF TRUST(?: [\d -]+)?$/im.test(t)) ||
    texts.some((t) =>
      /\b(?:SUPPLEMENT TO MASTER|ASSIGNMENT OF|RELEASE OF|MODIFICATION OF) (?:THE )?DEED OF TRUST\b/i.test(
        t,
      ),
    )
  )
    throw invalidSourceRecord;
  const dates = (pattern) =>
    unique(
      texts.flatMap((t) => [...t.matchAll(pattern)].map(dateValue)),
      'loan dates',
    )
  const readRole = (regex) =>
    unique(
      lines.flatMap((t) => [...t.matchAll(regex)].map((m) => clean(m[1]).replace(/\.+$/, ''))),
      'party',
    )
  let amount, note, end, lender, trustee, parties, site
  if (texts.some((t) => /A\. Specific Debts\./i.test(t))) {
    // Distinguish the one expressly stated note from any contingent future advances.
    if (
      texts.some((t) =>
        /\b(?:has the address of|commonly known as|multiple parcels|tract (?:two|2)|condominium unit)\b/i.test(
          t,
        ),
      )
    )
      throw invalidSourceRecord;
    const sites = []
    const records = texts.map((t) => {
      const terms = [
        ...t.matchAll(
          /A\. Specific Debts\..{1,180}?A promissory note or other agreement, No\. (\d+), dated ([A-Z]+ \d{1,2}, \d{4}), from ([A-Z .'-]+) \(Borrower\) to Lender, with a loan amount of \$([\d,]+\.\d\d) and maturing on ([A-Z]+ \d{1,2}, \d{4})\./gi,
        ),
      ]
      const location = [
        ...t.matchAll(
          /The property is located in ([A-Za-z]+) County at (.+?, [A-Z '-]+, Texas)(?: (\d{5})\.|(?= Together with))/gi,
        ),
      ]
      if (
        terms.length !== 1 ||
        location.length !== 1 ||
        upper(location[0][1]) !== 'MCLENNAN' ||
        (t.match(/\b(?:loan amount|principal sum|principal amount|note amount)\b/gi) ?? []).length !== 1 ||
        (t.match(/\$[\d,]+\.\d\d/g) ?? []).length !== 2 ||
        !/Nothing in this Security Instrument shall constitute a commitment to make additional or future advances/i.test(
          t,
        )
      )
        throw invalidSourceRecord;
      if (location[0][3]) sites.push(location[0][2] + ' ' + location[0][3])
      return JSON.stringify([...terms[0].slice(1), location[0][2]])
    })
    if (records.length < 2) throw Error('Specific debt requires corroboration')
    const [, issued, borrower, dollars, maturity] = JSON.parse(unique(records, 'specific debt', true))
    if (!/^\d{1,3}(?:,\d{3})*\.\d{2}$/.test(dollars)) throw Error('Invalid loan amount')
    amount = Number(dollars.replace(/,/g, ''))
    if (!(amount > 0 && amount < Number.MAX_SAFE_INTEGER)) throw invalidSourceRecord;
    note = dateValue(issued.match(/(\w+) (\d+), (\d+)/))
    end = dateValue(maturity.match(/(\w+) (\d+), (\d+)/))
    lender = readRole(/^LENDER:\s*([^\n]+)/gm)
    trustee = readRole(/^TRUSTEE:\s*([^\n]+)/gm)
    if (!trustee) throw Error('Missing trustee')
    site = parseSite(unique(sites, 'full security property address', true))
    parties = namedBorrowers(borrower, index, lender)
  } else {
    if (texts.some((t) => /future advances/i.test(t))) throw Error('Unsupported future advances')
    amount = principal(texts)
    site = collateral(texts)
    note = dates(/promissory note dated ([A-Z]+) (\d\d?),? (\d{4})/gi)
    end = dates(/debt in ful[lF] not later than ([A-Z]+) (\d\d?),? (\d{4})/gi)
    lender = readRole(
      /^\(B\) ["'“]?Lender[lt"'”]{0,3}\s*is\s+(.+?)(?=, A Federally Chartered Credit Union|\.+ Lender is|\n|$)/gim,
    )
    trustee = readRole(/^\(C\) ["'“]?Trustee[l"'”]{0,2}\s+is\s+(.+?)(?=[.,:] Trustee|\n|$)/gim)
    parties = borrowers(lines, index, lender || '')
  }
  // The sole indexed grantor must be the company named as borrower, never a
  // nominee, trustee, lender or another organization appearing in the index.
  parties = parties.filter(
    ({ type, data }) =>
      type !== 'company' ||
      (trustee && key(trustee) !== key(data.name) && !key(lender).includes(key(data.name))),
  )
  const { address, written } = site
  if ((note && note > index.date) || (end && end <= (note ?? index.date)))
    throw invalidSourceRecord;
  if (!lender || !key(lender) || !key(index.grantees).includes(key(lender)))
    throw Error('Missing or conflicting original lender')
  const mins = texts.flatMap((t) =>
    [...t.matchAll(/\bMIN[: ]+(\d{7}-?\d{10}-?\d)\b/g)].map((m) => m[1].replace(/-/g, '')).filter(validMin),
  )
  const parcel = unique(
    texts.flatMap((t) =>
      [...t.matchAll(/\b(?:A\.?P\.?N\.?|PIN|Parcel (?:ID|Number))\s*#?:\s*(\d{4,9}|\d{15})\b/gi)].map(
        (m) => m[1],
      ),
    ),
    'parcel number',
  )
  if (
    parcel &&
    (/^0+$/.test(parcel) || texts.some((t) => /\bA\.?P\.?N\.?\s*#?:\s*\d+\s*(?:,|&|AND)\s*\d+/i.test(t)))
  )
    throw invalidSourceRecord;
  const rider = (label) => {
    const marks = texts.flatMap((t) => [
      ...t.matchAll(new RegExp('(?:^| )([*☑✓✔□☐]|\\[X\\]) ' + label + ' Rider', 'gi')),
    ])
    const mark = unique(
      marks.map((m) => (/[□☐]/.test(m[1]) ? 'empty' : 'checked')),
      'rider',
    )
    return mark ? mark === 'checked' : null
  }
  const loan = {
    loan_identifier: '48309:' + index.number,
    recording_date: index.date,
    loan_amount: amount,
    note_amount: amount,
    note_date: note,
    end_date: end,
    lender_name: lender,
    trustee_name: trustee,
    property_address_as_written: written,
    mers_mortgage_identification_number: unique(mins, 'MERS MIN'),
    mortgage_type: texts.some((t) => /\bFHA Case No/i.test(t))
      ? 'Fha'
      : texts.some((t) => /\bVA Case No/i.test(t))
        ? 'Va'
        : null,
    loan_purpose_type: texts.some((t) => /PURCHASE MONEY DEED OF TRUST/i.test(t)) ? 'Purchase' : null,
    planned_unit_development_rider_indicator: rider('Planned Unit Development'),
    condominium_rider_indicator: rider('Condominium'),
    interest_rate_type: rider('Adjustable Rate') ? 'Adjustable' : null,
    occupancy: rider('Second Home') ? 'SecondHome' : null,
    prepayment_penalty_indicator: rider('Prepayment Penalty'),
    borrower_count: null,
    lien_priority_type: null,
    loan_term_months: null,
    loan_closing_date: null,
    note_rate_percent: null,
  }
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  for (const { name, request } of input.captures.captures) {
    const source = 'source_http_request_' + name
    await writeJson(source, request)
    if (input.capture_documents?.[name])
      await link('source_http_request_has_source_document', source, input.capture_documents[name])
  }
  async function emit(type, name, data, indexed = true) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request_document')
    if (indexed) await link(type + '_has_source_http_request', name, 'source_http_request_detail')
  }
  await emit('loan', 'loan', loan)
  await emit('deed', 'deed', { instrument_number: index.number, deed_type: 'Deed of Trust' })
  await link('loan_has_deed', 'loan', 'deed')
  await emit('normalized_address', 'normalized_address', address, false)
  await link('loan_has_address', 'loan', 'normalized_address')
  if (parcel) {
    await emit('parcel', 'parcel', { parcel_identifier: parcel }, false)
    await link('parcel_has_loan', 'parcel', 'loan')
  }
  for (const [i, { type, data }] of parties.entries()) {
    const name = type + '_' + i
    await emit(type, name, data)
    await link(type + '_has_loan', name, 'loan')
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
