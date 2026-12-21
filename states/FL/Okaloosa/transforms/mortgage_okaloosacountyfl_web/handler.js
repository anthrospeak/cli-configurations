import * as cheerio from 'cheerio'

export const config = { timeoutMs: 300000 }
const base = 'https://okaloosacountyfl-web.tylerhost.net/web/'
const clean = (s) => s.trim().replace(/\s+/g, ' ')
const plain = (s) => s.normalize('NFKD').replace(/\p{M}/gu, '')
const upper = (s) => clean(plain(s)).toUpperCase()
const key = (s) => upper(s).replace(/[^A-Z0-9]/g, '')

function unique(values, label, required = false) {
  const distinct = new Set(values.filter(Boolean))
  if (distinct.size > 1 || (required && !distinct.size))
    throw Error('Missing or conflicting ' + label)
  return [...distinct][0] ?? null
}

function checkDetail(manifest, html) {
  const entries = manifest.captures
  const detail = entries.find((c) => c.name === 'detail')?.request
  const scan = entries.find((c) => c.name === 'document')?.request
  const file = scan?.url?.match(/\/servepdf\/SCALED-(DOC\d+S\d+)\.1\.pdf\/(\d{7})\.pdf$/)
  if (
    entries.length !== 2 ||
    !file ||
    manifest.sourceUrl !== base + 'document/' + file[1] + '?search=DOCSEARCH138S1' ||
    Object.keys(detail?.multiValueQueryString ?? {}).length !== 1 ||
    JSON.stringify(scan.multiValueQueryString) !==
      JSON.stringify({ index: ['1'], allowDownload: ['true'], allowPrint: ['true'] }) ||
    detail?.method !== 'GET' ||
    scan.method !== 'GET' ||
    detail.url !== base + 'document/' + file[1] ||
    detail.multiValueQueryString?.search?.join() !== 'DOCSEARCH138S1' ||
    scan.url !== base + 'document' + file[0] ||
    manifest.request_identifier !== 'okaloosa-or:' + file[2]
  )
    throw invalidSourceRecord;
  const $ = cheerio.load(html)
  $('script, style').remove()
  const text = clean($('body').text())
  const m = text.match(
    /Document Type MORTGAGE Recording Information Document Number: (\d+) Recording Date: (\d\d)\/(\d\d)\/(\d{4}) \d{1,2}:\d\d:\d\d [AP]M/,
  )
  const viewer = $('#primaryPdfViewerDiv')
  if (
    !m ||
    m[1] !== file[2] ||
    (text.match(/Document Number:/g) ?? []).length !== 1 ||
    (text.match(/Recording Date:/g) ?? []).length !== 1 ||
    viewer.length !== 1 ||
    !html.includes(
      "selfservice.document.pdfJsUrl = '/web/document-image-pdfjs/" +
        file[1] +
        '/' +
        file[2] +
        ".pdf?allowDownload=true&index=1';",
    )
  )
    throw invalidSourceRecord;
  const count = Number(text.match(/Number Pages: (\d+)/)?.[1])
  if (!Number.isInteger(count) || count < 1) throw Error('Missing clerk page count')
  const pins = [...text.matchAll(/Parcel: ([A-Z\d-]+)/g)].map((m) => m[1].replace(/-/g, ''))
  if (pins.some((p) => !/^\d{3}[NS]\d{2}[A-Z\d]{12}$/.test(p)))
    throw Error('Ambiguous clerk parcel')
  const pin = unique(pins, 'clerk parcel')
  const date = [m[4], m[2], m[3]].join('-')
  if (new Date(date).toISOString().slice(0, 10) !== date) throw invalidSourceRecord;
  const grantors = text.match(/Grantor: (.+?) Grantee:/)?.[1] ?? ''
  const grantees = text.match(/Grantee: (.+?) (?:Legal |Purchase)/)?.[1] ?? ''
  return { number: m[1], date, grantors, grantees, count, pin }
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
        /(?:signed the Note to pay|Borrower owes) Lender (.{5,330}?)\s*Dollars \(U\.S\. \$\s*([\d, ]+\.\s*\d\d)(?!\d)/gi,
      ),
    ]
    if (clauses.length > 1) throw Error('Multiple note clauses')
    for (const [, words, figure] of clauses) {
      // Ignore an empty OCR word field only if another reading supplies
      // the complete clause. All numeric readings still have to agree below.
      if (/^[*+• ]+$/.test(words)) continue
      const digits = figure.replace(/ /g, '')
      if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)\.\d\d$/.test(digits)) throw Error('Malformed principal')
      const cents = words.match(/(?:(?:NO|\d\d)\s*\/\s*100|\bNO[A-Z]{0,3}(?=\*))[ *•]*$/i)
      let total = 0
      let block = 0
      for (const token of upper(words.slice(0, cents?.index).replace(/[*•]/g, ' '))
        .replace(/([A-Z])(?=THOUSAND|MILLION|HUNDRED)/g, '$1 ')
        .replace(
          /(TWENTY|THIRTY|FORTY|FIFTY|SIXTY|SEVENTY|EIGHTY|NINETY)(ONE|TWO|THREE|FOUR|FIVE|SIX|SEVEN|EIGHT|NINE)\b/g,
          '$1 $2',
        )
        .split(/[ -]+/)) {
        if (token === 'AND') continue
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
      /\b(?:principal (?:sum|amount)|loan amount|note amount|borrower owes)\b[^$]{0,100}\$\s*([\d, ]+(?:\. *\d\d)?)/gi,
    ))
      if (!clauses.length || Number(m[1].replace(/[, ]/g, '')) !== amounts.at(-1))
        throw Error('Additional principal requires review')
  }
  const value = unique(amounts, 'note principal', true)
  for (const text of texts) {
    for (const m of text.matchAll(/Dollars \(U\.S\. \$\s*([\d, ]+\.\s*\d\d)/gi))
      if (Number(m[1].replace(/[, ]/g, '')) !== value) throw Error('Conflicting dollar amounts')
  }
  return value
}

function collateral(texts) {
  const addresses = [],
    written = []
  for (const text of texts) {
    if (/\b(?:condominium unit|multiple parcels|tract (?:2|two))\b/i.test(text))
      throw invalidSourceRecord;
    const clause = text
      .replace(/\[Type of Recording Jurisdiction\]/gi, '')
      .replace(/prop- erty/gi, 'property')
    for (const m of clause.matchAll(/property located in (?:the )?County\s+of ([a-z]+)/gi))
      if (upper(m[1]) !== 'OKALOOSA') throw Error('Conflicting property county')
    if (/\bProperty Address\s*[:#]|commonly known as\s*[:#]?\s*\d/i.test(text))
      throw invalidSourceRecord;
    let found = false
    for (const m of text.matchAll(
      /has the address of (.{3,165}?)(?=\s+(?:\(|iI|i\u0130|i\u1eca|\[Zip|[*'"“])[^ ]* *Property\b)/gi,
    )) {
      found = true
      const line = m[1]
        .replace(/\s*\[Street\]\s*\[City\]/gi, '')
        .replace(/\s*\[Street\]\s*/i, ', ')
        .replace(/\s*[›,]\s*/g, ', ')
      const parts = line.match(/^([^,]+), ([A-Z '-]+?),? (Florida|FL) (325\d{2})(?:-(\d{4}))?$/i)
      // An unreadable form label in one OCR engine is tolerable only when the
      // other engine reads the identical street, locality and ZIP in full.
      if (!parts) {
        const raw = m[1].match(
          /^([^,]+), ([A-Z '-]+?) [\[(]Street. .City. (?:Horida|Fl[o0]rida) (325\d\d(?:-\d{4})?)$/i,
        )
        if (
          raw &&
          texts.some((t) =>
            upper(t).includes(
              upper(
                'has the address of ' +
                  raw[1] +
                  ', ' +
                  raw[2] +
                  ' [Street] [City] Florida ' +
                  raw[3],
              ),
            ),
          )
        )
          continue
        throw Error('Unclear collateral address')
      }
      if (
        /\b(?:UNKNOWN|REDACTED|UNASSIGNED|NONE|TBD|UNAVAILABLE|NULL|VACANT|NO ADDRESS|UNNAMED|UNDETERMINED|NOT ASSIGNED|PLACEHOLDER|INVALID|PENDING|TBA|UNDEFINED|UNNAMED|NA|NOT AVAILABLE|UNADDRESSED|TEST|MASKED|X+|NONAME|NO NAME|NOT PROVIDED|NO CITY|UNASSIGNED|EXEMPT|CONFIDENTIAL|MULTIPLE|PO BOX)\b/i.test(
          line,
        ) ||
        /\b(?:APT|UNIT|SUITE|STE)\b/i.test(parts[2])
      )
        throw invalidSourceRecord;
      const words = upper(parts[1]).split(' ')
      const number = words.shift()
      const unit = /^(?:APT|UNIT|STE|SUITE|#)$/.test(words.at(-2)) ? words.splice(-2)[1] : null
      const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
      const pre = direction.test(words[0]) ? words.shift() : null
      const post = direction.test(words.at(-1)) ? words.pop() : null
      const suffixes = {
        RUN: 'Run',
        VLY: 'Vly',
        VALLEY: 'Vly',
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
      const suffix = suffixes[words.pop()]
      if (
        !suffix ||
        !/[A-Z]/.test(words.join('')) ||
        !/[A-Z]/i.test(parts[2]) ||
        /^9{5,}$/.test(number) ||
        !/^[1-9]\d*[A-Z]?$/.test(number) ||
        !words.length ||
        words.some(
          (w) => !/^[A-Z'-]+$/.test(w) || /^(?:APT|UNIT|STE|SUITE|BLDG|LOT|AND|UNKNOWN)$/.test(w),
        ) ||
        (unit && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit))
      )
        throw invalidSourceRecord;
      addresses.push(
        JSON.stringify({
          country_code: 'US',
          state_code: 'FL',
          county_name: 'Okaloosa',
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
        }),
      )
      written.push(line)
    }
    if (!found && /has the address of/i.test(text)) throw invalidSourceRecord;
  }
  if (
    !texts.some((t) =>
      /following described prop(?:erty|-).{0,90}?of Okaloosa\b.{0,380}?has the address of/i.test(t),
    )
  )
    throw invalidSourceRecord;
  if (texts.some((t) => (t.match(/has the address of/gi) || []).length > 1))
    throw invalidSourceRecord;
  return { address: JSON.parse(unique(addresses, 'property address', true)), written: written[0] }
}

function borrowers(texts, index, lender) {
  const entries = texts.flatMap((t) => [
    ...t.matchAll(
      /\([AB]\) ["'“]?Borrower["”']{0,2} is (.{3,220}?)(?= currently residing at|\. Borrower is the mortgagor)/gi,
    ),
  ])
  const candidates = entries.map((m) =>
    upper(m[1])
      .replace(/\./g, '')
      .replace(/,? (?:AS )?JOINT TENANTS WITH RIGHTS? OF SURVIVORSHIP$/, '')
      .replace(/,? (?:AN? )?(?:UNMARRIED|MARRIED|SINGLE) (?:MAN|WOMAN|PERSON),?/g, '')
      .replace(/ AND UNMARRIED WOMEN$/, '')
      .replace(
        /, (?:MARRIED TO EACH OTHER|HUSBAND AND WIFE|WIFE AND HUSBAND)(?: AS THEIR SEPARATE AND NON-HOMESTEAD PROPERTY)?(?:,|$)/g,
        '',
      )
      .replace(/,$/, ''),
  )
  // Require one unambiguous surname-first rotation in the same filing.
  const splitName = (part) => {
    const words = part.split(' ')
    if (
      words.length < 2 ||
      words.length > 5 ||
      words.some((w) => !/^[A-Z]+(?:[-'][A-Z]+)*$/.test(w))
    )
      return
    const choices = []
    for (let n = 1; n < words.length; n++) {
      const last = words.slice(n).join(' '),
        given = words.slice(0, n)
      if (
        (' ' + upper(index.grantors).replace(/[.,]/g, '') + ' ').includes(
          ' ' + last + ' ' + given.join(' ') + ' ',
        )
      )
        choices.push({ last, given })
    }
    return choices.length === 1 ? choices[0] : undefined
  }
  const names = unique(
    candidates.filter((n) =>
      n.split(' AND ').every((part) => {
        if (/\b(?:LLC|INC|LP|LTD|CORPORATION)\.?$/.test(part))
          return key(part) === key(index.grantors)
        return !!splitName(part)
      }),
    ),
    'borrower',
  )
  if (
    !names ||
    /\b(?:TRUST|TRUSTEE|MERS|NOMINEE|SERVICER|LENDER|JOINED BY|SPOUSE|BANK)\b/.test(names)
  )
    return []
  if (/\b(?:LLC|INC|LP|LTD|CORPORATION)\.?$/.test(names)) {
    if (
      candidates.some((n) => key(n) !== key(names)) ||
      /\b(?:MORTGAGE ELECTRONIC REGISTRATION SYSTEMS|SERVICING|NOMINEE)\b/.test(names) ||
      key(index.grantors) !== key(names) ||
      key(index.grantees).includes(key(names)) ||
      key(lender) === key(names) ||
      /\bAND\b/.test(names)
    )
      return []
    return [{ type: 'company', data: { name: names, sunbiz_document_number: null } }]
  }
  if (/\b(?:LLC|INC|LP|LTD|CORPORATION)\b/.test(names)) return []
  const parties = []
  for (const name of names.split(' AND ')) {
    const { last, given: words } = splitName(name)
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

async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  const index = checkDetail(input.captures, await readCapture('detail'))
  const pdf = readCaptureBytes('document')
  if (!pdf || pdf.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Missing original mortgage PDF')
  const pages = ocr(pdf, { engines: true, pages: 4 })
  if (!pages.length || pages.length > 4) throw Error('Missing recorded pages')
  const lines = ['vision', 'livetext', 'tesseract']
    .filter((k) => pages.every((p) => typeof p[k] === 'string'))
    .map((k) => plain(pages.map((p) => p[k]).join('\n')))
  const texts = lines.map(clean)
  if (pages.length !== Math.min(4, index.count)) throw Error('Incomplete OCR window')
  for (const [i, page] of pages.entries()) {
    const stamps = Object.values(page)
      .filter((v) => typeof v === 'string')
      .flatMap((v) => [
        ...clean(v).matchAll(
          /\b(File\s*#\s*:?|DOC\s*#)\s*(\d{7})[ _]*(?:Page (\d+) of (\d+) )?(\d\d)\/(\d\d)\/(\d{4}) \d\d?:\d\d [AP]M/gi,
        ),
      ])
    if (
      !stamps.length ||
      stamps.some(
        (m) =>
          m[2] !== index.number ||
          (i === 0 ? !/^File/i.test(m[1]) : +m[3] !== i + 1 || +m[4] !== index.count) ||
          [m[7], m[5], m[6]].join('-') !== index.date,
      )
    )
      throw invalidSourceRecord;
  }
  if (
    texts.some((t) =>
      /\b(?:line of credit|credit limit|revolving|maximum (?:principal|loan|credit)|credit line|home equity conversion|future advances)\b/i.test(
        t,
      ),
    )
  )
    throw Error('Credit facility cannot establish principal')
  if (
    texts.some((t) =>
      /\bre-?record(?:ing|ed)\b|corrective mortgage|no new (?:debt|indebtedness)/i.test(t),
    )
  )
    throw invalidSourceRecord;
  if (
    !texts.some((t) => /\bMORTGAGE\b.{0,120}\bDEFINITIONS\b/i.test(t)) ||
    texts.some((t) =>
      /\b(?:SUPPLEMENT TO MASTER|ASSIGNMENT OF|RELEASE OF|MODIFICATION OF) (?:THE )?MORTGAGE\b/i.test(
        t,
      ),
    )
  )
    throw Error('Not an original uniform mortgage')
  const amount = principal(texts)
  const { address, written } = collateral(texts)
  const dates = (pattern) =>
    unique(
      texts.flatMap((t) => [...t.matchAll(pattern)].map(dateValue)),
      'loan dates',
    )
  const note = dates(
    /promissory note(?: signed by Borrower and)? dated ([A-Z]+) (\d\d?),? (\d{4})/gi,
  )
  const end = dates(/debt in ful[lF] not later than ([A-Z]+) (\d\d?),? (\d{4})/gi)
  if ((note && note > index.date) || (end && end <= (note ?? index.date)))
    throw invalidSourceRecord;
  const lenders = texts.flatMap((t) =>
    [...t.matchAll(/\([BCD]\) ["'“]?Lender[lt"'”]{0,3}\s*is\s+(.{2,120}?)\.? Lender is/gi)]
      .map((m) => clean(m[1]))
      .filter(
        (n) => key(n).length > 3 && key(index.grantees).includes(key(n.replace(/\bdba\b/gi, ''))),
      ),
  )
  const lender = unique(lenders, 'indexed original lender', true)
  const mins = texts.flatMap((t) =>
    [...t.matchAll(/\bMIN[: ]+([\d -]{18,38})/g)]
      .map((m) => m[1].replace(/\D/g, ''))
      .filter(validMin),
  )
  const readings = texts.flatMap((t) =>
    [
      ...t.matchAll(
        /\b(?:A\.?P\.?N\.?|PIN|Parcel (?:ID|Number|No\.?))\s*#?\s*:?\s*(?:[A-Z]{1,3} )?([\dA-Z-]{15,25})\b/gi,
      ),
    ].map((m) => upper(m[1]).replace(/-/g, '')),
  )
  // OCR commonly reads a township S as 5. Never repair from the index alone.
  const parcels = readings.filter(
    (p) =>
      !(
        /^\d{3}5/.test(p) &&
        index.pin &&
        index.pin === p.slice(0, 3) + 'S' + p.slice(4) &&
        readings.includes(index.pin)
      ),
  )
  if (parcels.some((p) => !/^\d{3}[NS]\d{2}[A-Z\d]{12}$/.test(p)))
    throw Error('Unreadable instrument parcel')
  const parcel = unique(parcels, 'parcel number')
  if (index.pin && parcel !== index.pin) throw invalidSourceRecord;
  const rider = (label) => {
    const marks = texts.flatMap((t) => [
      ...t.matchAll(new RegExp('(?:^| )(☑|✓|✔|×|x|\\[x[)\\]]?|□|☐) ' + label + ' Rider', 'gi')),
    ])
    const mark = unique(
      marks.map((m) => (/[□☐]/.test(m[1]) ? 'empty' : 'checked')),
      'rider',
    )
    return mark ? mark === 'checked' : null
  }
  // The checked square can appear as an asterisk on low-resolution forms.
  // Require the VA case heading as well as the marked VA rider in that case.
  const va =
    rider('V\\.A\\.') ||
    (texts.some((t) => /\bCASE #:\s*\d{2}-\d{2}-[A-Z0-9]-\d{7}\b/i.test(t)) &&
      texts.some((t) => /\* V\.A\. Rider/i.test(t)))
  const fha = texts.some((t) => /\bFHA (?:Case No|Florida Mortgage)/i.test(t))
  if (va && fha) throw Error('Conflicting loan programs')
  const pud =
    rider('Plan(?:nn?|ri)ed Un[iIl]t Development') ??
    (va && texts.some((t) => /\* Planned Un[iIl]t Development Rider/i.test(t)) ? true : null)
  const loan = {
    loan_identifier: '12091:' + index.number,
    recording_date: index.date,
    loan_amount: amount,
    note_amount: amount,
    note_date: note,
    end_date: end,
    lender_name: lender,
    trustee_name: null,
    property_address_as_written: written,
    mers_mortgage_identification_number: unique(mins, 'MERS MIN'),
    mortgage_type: fha ? 'Fha' : va ? 'Va' : null,
    loan_purpose_type: texts.some((t) => /PURCHASE MONEY (?:FHA Case No\.? )?MORTGAGE/i.test(t))
      ? 'Purchase'
      : null,
    planned_unit_development_rider_indicator: pud,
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
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_' + to, from, to })
  for (const { name, request } of input.captures.captures) {
    const source = 'source_http_request_' + name
    await writeJson(source, request)
    if (!input.capture_documents?.[name]) throw Error('Missing embedded instrument evidence')
    await link('source_http_request_has_source_document', source, input.capture_documents[name])
  }
  async function emit(type, name, data, indexed = true) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request_document')
    if (indexed) await link(type + '_has_source_http_request', name, 'source_http_request_detail')
  }
  await emit('loan', 'loan', loan)
  await emit('deed', 'deed', { instrument_number: index.number, deed_type: 'Mortgage' })
  await link('loan_has_deed', 'loan', 'deed')
  await emit('normalized_address', 'normalized_address', address, false)
  await link('loan_has_address', 'loan', 'normalized_address')
  if (parcel) {
    await emit('parcel', 'parcel', { parcel_identifier: parcel }, !!index.pin)
    await link('parcel_has_loan', 'parcel', 'loan')
  }
  for (const [i, { type, data }] of borrowers(texts, index, lender).entries()) {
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
