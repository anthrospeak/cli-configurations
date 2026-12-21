const clean = (s) =>
  String(s ?? '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .trim()
    .replace(/\s+/g, ' ')
const key = (s) =>
  clean(
    clean(s)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, ' '),
  )
function agree(values, label, required = true) {
  const unique = [...new Set(values)]
  if (unique.length > 1 || (!unique.length && required))
    throw Error('Missing or conflicting ' + label)
  return unique[0] ?? null
}
function dateOk(s) {
  return (
    typeof s === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  )
}
function recording(input, readCaptureBytes, ocr) {
  const captures = input.captures.captures,
    c = captures[0]
  // Capture labels are constraints only. The stamp supplies all recorded facts.
  const m = /^mortgage-(\d+)-(\d+)-(\d+)-(\d{4}-\d\d-\d\d)-(\d+)$/.exec(c?.name)
  const req = c?.request,
    q = req?.multiValueQueryString
  if (
    captures.length !== 1 ||
    !m ||
    req?.url !== 'https://isol.alachuaclerk.org/Controls/printHelper.aspx' ||
    req.method !== 'GET' ||
    Object.keys(q || {}).join() !== 'r' ||
    q.r.length !== 1 ||
    !/^0\.\d+$/.test(q.r[0])
  )
    throw invalidSourceRecord;
  const bytes = readCaptureBytes(c.name)
  if (bytes.subarray(0, 5).toString() !== '%PDF-') throw Error('Missing original PDF')
  const pages = ocr(bytes, { engines: true, pages: 4 })
  if (pages.length !== Math.min(+m[5], 4) || !pages.length) throw Error('Missing recorded pages')
  const first = Object.values(pages[0]).map((v) => clean(v).slice(0, 820))
  const find = (pattern, format, label) =>
    agree(
      first.flatMap((t) => [...t.matchAll(pattern)].map(format)),
      label,
    )
  const instrument = find(/INSTRUMENT\s*#\s*(\d+)/gi, (x) => x[1], 'recorded instrument')
  const count = find(/\b(\d+) PG\(S\)/gi, (x) => Number(x[1]), 'page count')
  const date = find(
    /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\s+\d{1,2}:\d\d (?:AM|PM)\b/gi,
    (x) => x[3] + '-' + x[1].padStart(2, '0') + '-' + x[2].padStart(2, '0'),
    'filing date',
  )
  const bookPage = find(
    /\bBOOK (\d+) PAGE (\d+)\b/gi,
    (x) => x[1] + '/' + x[2],
    'recording reference',
  )
  if (
    !dateOk(date) ||
    date !== m[4] ||
    instrument !== m[1] ||
    count !== +m[5] ||
    bookPage !== m[2] + '/' + m[3] ||
    !first.some(
      (t) => /RECORDED IN OFFICIAL RECORDS/i.test(t) && /ALACHUA COUNTY, FLORIDA/i.test(t),
    )
  )
    throw invalidSourceRecord;
  for (let i = 1; i < pages.length; i++) {
    const labels = Object.values(pages[i])
      .map((t) => clean(t).match(/^(\d+) Page (\d+) of (\d+)\b/i))
      .filter(Boolean)
    if (
      !labels.length ||
      labels.some((x) => x[1] !== instrument || +x[2] !== i + 1 || +x[3] !== count)
    )
      throw invalidSourceRecord;
  }
  const texts = Object.keys(pages[0]).map((k) => clean(pages.map((p) => p[k] || '').join(' ')))
  const [book, page] = bookPage.split('/')
  return { instrument, count, date, book, page, texts, c }
}
function spelled(n) {
  const small =
    'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split(
      ' ',
    )
  if (n < 20) return small[n]
  for (const [size, word] of [
    [1000000, 'MILLION'],
    [1000, 'THOUSAND'],
    [100, 'HUNDRED'],
  ]) {
    if (n >= size)
      return spelled(Math.floor(n / size)) + ' ' + word + (n % size ? ' ' + spelled(n % size) : '')
  }
  return (
    'ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ')[
      Math.floor(n / 10)
    ] + (n % 10 ? ' ' + small[n % 10] : '')
  )
}
function money(raw) {
  const value = raw.replace(/\s/g, '')
  if (!/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d\d$/.test(value)) throw Error('Malformed amount')
  return Number(value.replace(/[$,]/g, ''))
}
function parseDate(text) {
  const m = /^([A-Za-z]+) (\d{1,2})\s*,? (\d{4})$/.exec(text)
  const month =
    'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'
      .split(' ')
      .indexOf(m?.[1].toUpperCase()) + 1
  const date = m && m[3] + '-' + String(month).padStart(2, '0') + '-' + m[2].padStart(2, '0')
  if (!dateOk(date)) throw invalidSourceRecord;
  return date
}
function site(texts) {
  const sites = []
  if (!texts.some((t) => /Property Address/i.test(t))) throw invalidSourceRecord;
  for (const text of texts) {
    const matches = [
      ...text.matchAll(
        /which currently has the address of (.{1,155}?)\s*[,›]?\s*(Florida|FL) (\d{5}(?:-\d{4})?)(?:[^a-z0-9]{0,9}|\s*[^\x00-\x7F]i?)Property\b/gi,
      ),
    ]
    if (matches.length !== (text.match(/which currently has the address of /gi) || []).length)
      throw invalidSourceRecord;
    for (const m of matches) {
      const written = clean(
        m[1].replace(/[\[(](?:Stree[tl]|City)[\])j]/gi, ' ').replace(/\s+,/g, ','),
      ).replace(/,$/, '')
      const normalized = written.replace(
        /^(\d+) (NORTHEAST|NORTHWEST|SOUTHEAST|SOUTHWEST) /i,
        (_, num, dir) => num + ' ' + dir[0].toUpperCase() + dir[5].toUpperCase() + ' ',
      )
      const a =
        /^([1-9]\d*) (?:(NE|NW|SE|SW|N|S|E|W) )?([\w '\-]+?) (Ave|Rd|Dr|St|Blvd|Ct|Pl|Ln|Way|Cir|Ter|Trl|Pkwy|Loop|Lane|Avenue|Drive|Road|Street|Court|Place|Circle|Terrace|Trail|Boulevard|Parkway)(?: (NE|NW|SE|SW|N|S|E|W))?(?:,? (?:Unit|Apt|Ste|#) *([A-Z0-9-]+))?,? ([A-Za-z1 '\-]+)$/i.exec(
          normalized,
        )
      if (
        !a ||
        !/^3[2-4]\d{3}/.test(m[3]) ||
        !/[A-Z]/i.test(a[3]) ||
        /^(?:0+|X+|NA|N-A|UNK)$/i.test(a[6] || '') ||
        /\b(?:NOT ASSIGNED|MASKED|PENDING|UNDISCLOSED|NO STREET|NO SITUS|PLACEHOLDER|NOT KNOWN|NOT PROVIDED|NO NAME|UNKNOWN|RESTRICTED)\b/i.test(
          written,
        ) ||
        /\b(UNK(?:NOWN)?|UNAVAILABLE|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NO ADDRESS|REDACTED|WITHHELD|EXEMPT|CONFIDENTIAL|N\/A|NOT AVAILABLE|APT|UNIT|SUITE|STE)\b/i.test(
          a[3] + ' ' + a[7] + ' ' + (a[6] || ''),
        )
      )
        throw invalidSourceRecord;
      const city = a[7]
      if (
        !/^[A-Za-z][A-Za-z '\-]+$/.test(city) ||
        /^(NA|X+)$/i.test(city) ||
        /^(NA|X+)$/i.test(a[3])
      )
        throw Error('Unreadable city')
      const zip = m[3].split('-')
      const address = {
        country_code: 'US',
        state_code: 'FL',
        county_name: 'Alachua',
        street_number: a[1],
        street_name: a[3].toUpperCase(),
        street_suffix_type:
          {
            LANE: 'Ln',
            AVENUE: 'Ave',
            DRIVE: 'Dr',
            ROAD: 'Rd',
            STREET: 'St',
            COURT: 'Ct',
            PLACE: 'Pl',
            CIRCLE: 'Cir',
            TERRACE: 'Ter',
            TRAIL: 'Trl',
            BOULEVARD: 'Blvd',
            PARKWAY: 'Pkwy',
          }[a[4].toUpperCase()] || a[4][0].toUpperCase() + a[4].slice(1).toLowerCase(),
        street_pre_directional_text: a[2]?.toUpperCase() || null,
        street_post_directional_text: a[5]?.toUpperCase() || null,
        unit_identifier: a[6]?.toUpperCase() || null,
        city_name: city.toUpperCase(),
        postal_code: zip[0],
        plus_four_postal_code: zip[1] || null,
        route_number: null,
      }
      const literal = written.slice(0, -a[7].length) + city
      const separator =
        /[,›]\s*(?:Florida|FL) \d{5}/i.test(m[0]) || /,\s*\[Street/i.test(m[1]) ? ', ' : ' '
      sites.push({ address, written: literal + separator + m[2] + ' ' + m[3] })
    }
  }
  agree(
    sites.map((s) => JSON.stringify(s.address)),
    'property address',
  )
  return sites[0]
}
function principal(texts) {
  const amounts = [],
    wordChecks = []
  for (const raw of texts) {
    if (
      /line of credit|credit (?:limit|line)|revolving credit|maximum principal|open.end mortgage|reverse mortgage|modification of mortgage|future advance mortgage/i.test(
        raw,
      )
    )
      throw Error('Not an original fixed principal instrument')
    // A page break can fall inside the number words. Strip only the identified form footer and page header.
    const text = raw.replace(
      /FLORIDA FHA SECURITY INSTRUMENT [\d/]+ \w+ Page \d+ of \d+ Asurity\.com Data ID: \w+ \d+ Page \d+ of \d+ Loan No: [\d-]+ /gi,
      '',
    )
    const notes = [
      ...text.matchAll(
        /Note evidences the legal obligation (.{1,660}?)Dollars\s*\(U\.S[.,]\s*\$\s*([\d, ]+\.\s*\d\s*\d)\s*\)\s*plus interest/gi,
      ),
    ]
    if (notes.length > 1) throw Error('Multiple principal clauses')
    for (const m of notes) {
      if (!/\bto pay Lende/i.test(m[1])) throw Error('Not the payment clause')
      const amount = money(m[2])
      if (!(amount > 0 && amount < 1e9)) throw invalidSourceRecord;
      amounts.push(amount)
      const words = /\bto pay Lender ([A-Z -]+?) AND (NO|\d\d)\s*\/100/i.exec(m[1])
      if (words)
        wordChecks.push(key(words[1]) + ' ' + (words[2].toUpperCase() === 'NO' ? '00' : words[2]))
    }
  }
  const amount = agree(amounts, 'principal on recorded note')
  // Require agreement with legible words. If obscured by form fill, require the
  // same numeric principal from both OCR engines in the explicit Note clause.
  const word = agree(wordChecks, 'written principal', false)
  if (word && word !== spelled(Math.floor(amount)) + ' ' + amount.toFixed(2).slice(-2))
    throw invalidSourceRecord;
  if (!word && amounts.length < 2) throw Error('Uncorroborated principal')
  for (const text of texts) {
    for (const m of text.matchAll(
      /(?:Dollars\s*\(U\.S[.,]|principal (?:sum|amount)(?: of)?)\s*\$\s*([\d, ]+\.\s*\d\s*\d)/gi,
    )) {
      if (money(m[1]) !== amount) throw invalidSourceRecord;
    }
  }
  return amount
}
function borrowers(texts) {
  const definitions = texts.flatMap((t) =>
    [
      ...t.matchAll(
        /\(A\) ["']?Borrower["']? is (.{1,300}?) (?:currently residing at|Borrower is the mortgagor)/gi,
      ),
    ].map((m) => clean(m[1]).toUpperCase()),
  )
  const def = agree(definitions, 'borrower definition', false)
  if (!def || definitions.length < 2) return []
  const company =
    /^([A-Z][A-Z0-9 .'-]+,? (?:LLC|CORPORATION|INC\.?|LTD\.?))(?:, A[N]? [A-Z ]+(?:COMPANY|CORPORATION))?\.?$/.exec(
      def,
    )
  if (
    company &&
    !/\b(?:AND|OR|AS|MERS|LENDER|NOMINEE|TRUSTEE|GUARANTOR|MORTGAGE ELECTRONIC REGISTRATION SYSTEMS)\b/.test(
      def,
    )
  )
    return [['company', { name: company[1], sunbiz_document_number: null }]]
  const names = def
    .replace(/, AS JOINT TENANTS WITH RIGHT OF SURVIVORSHIP$/, '')
    .replace(/, (?:HUSBAND AND WIFE|WIFE AND HUSBAND) AND /g, ' AND ')
    .replace(
      /,? (?:A |AN )?(?:UNMARRIED|MARRIED|SINGLE)(?: (?:PERSON|MAN|WOMAN))?[,.]?$|,? (?:WIFE AND HUSBAND|HUSBAND AND WIFE|A MARRIED COUPLE)[.,]?$/,
      '',
    )
    .split(' AND ')
  const result = []
  for (const n of names) {
    if (
      /\b(?:LLC|CORP|COMPANY|INC|PARTNERS|TRUST|TRUSTEE|ESTATE|CORPORATION|MERS|BANK|MARRIED|SINGLE|SPOUSE|HUSBAND|WIFE|UNMARRIED|LENDER|PARTNERSHIP|LIMITED|ASSOCIATION|HOLDINGS|PROPERTIES)\b/.test(
        n,
      )
    )
      return []
    const suffix = / (III|II|IV|JR|SR)$/.exec(n)?.[1]
    const m = /^([A-Z]{2,}) (?:([A-Z]+) )?([A-Z]{2,})$/.exec(
      suffix ? n.slice(0, -suffix.length - 1) : n,
    )
    if (!m) return []
    const proper = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
    result.push([
      'person',
      {
        first_name: proper(m[1]),
        middle_name: proper(m[2]),
        last_name: proper(m[3]),
        suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix || null,
        prefix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ])
  }
  return result
}
function parse(d) {
  const texts = d.texts
  if (
    !texts.some(
      (t) => /\bMORTGAGE\b/i.test(t) && /property located in the (?:county )?of Alachua\b/i.test(t),
    ) ||
    texts.some((t) => /property located in the (?:county )?of (?!Alachua\b)[A-Z]/i.test(t))
  )
    throw invalidSourceRecord;
  const address = site(texts)
  const loan_amount = principal(texts)
  const matches = (re) => texts.flatMap((t) => [...t.matchAll(re)])
  const note_date = agree(
    matches(/promissory note (?:signed by \w+ and )?dated ([a-z]+ \d{1,2}\s*,? \d{4})/gi).map((m) =>
      parseDate(m[1]),
    ),
    'note date',
  )
  const end_date = agree(
    matches(/in full not later than ([a-z]+ \d{1,2}\s*,? \d{4})/gi).map((m) => parseDate(m[1])),
    'maturity',
    false,
  )
  if (note_date > d.date || (end_date && end_date <= note_date))
    throw invalidSourceRecord;
  const lenders = matches(/\(B\) ["']?Lender["']? is (.{2,135}?)\.? Lender is an? /gi).map((m) =>
    clean(m[1]),
  )
  agree(lenders.map(key), 'lender', false)
  const lender_name =
    lenders.length >= 2 && !/^(?:MERS|MORTGAGE ELECTRONIC REGISTRATION SYSTEMS)\b/i.test(lenders[0])
      ? lenders[0]
      : null
  const parties = borrowers(texts)
  if (
    parties.some(
      ([type, party]) =>
        type === 'company' && (!lender_name || key(party.name) === key(lender_name)),
    )
  )
    throw Error('Borrower company cannot be distinguished from lender')
  const min = agree(
    matches(/\bMIN\s*[:#]?\s*(\d(?:[ -]?\d){17})(?![0-9])/gi).map((m) => m[1].replace(/\D/g, '')),
    'MIN',
    false,
  )
  if (
    min &&
    [...min].reverse().reduce((sum, n, i) => {
      const v = Number(n) * (i % 2 ? 2 : 1)
      return sum + (v > 9 ? v - 9 : v)
    }, 0) % 10
  )
    throw Error('Invalid MIN')
  const parcel = agree(
    matches(
      /\b(?:A\.?P\.?N\.?|P\.?I\.?N\.?|Folio|Parcel(?: ID| Identification| Number)?|Tax ID)\s*(?:#|No\.?)?\s*:?\s*(\d{5})[- ]?(\d{3})[- ]?(\d{3})\b/gi,
    ).map((m) => m.slice(1).join('-')),
    'parcel',
    false,
  )
  if (parcel === '00000-000-000') throw invalidSourceRecord;
  const purpose = agree(
    matches(
      /\b(?:this (?:is a |is an? )?|a )(purchase money mortgage|refinance of (?:an? )?existing loan)\b/gi,
    ).map((m) => (/^purchase/i.test(m[1]) ? 'Purchase' : 'Refinance')),
    'purpose',
    false,
  )
  const riders = matches(/check box(?: as applicable)?.{1,390}?(?=Security Instrument)/gi).map(
    (m) => m[0],
  )
  const checked = (label) =>
    riders.length >= 2 &&
    riders.every((t) => new RegExp('(?:^| )(?:\\[|I(?=×))?[X×]\\]? ' + label, 'i').test(t))
  const programs = texts.flatMap((t) => [
    ...(/\bFHA (?:Case|Florida Mortgage|Mortgage|SECURITY INSTRUMENT)|Modified for FHA\b/i.test(t)
      ? ['Fha']
      : []),
    ...(/MODIFIED FOR DEPARTMENT OF VETERANS AFFAIRS|VA Assumption Policy Rider/i.test(t) ||
    checked('V\\.A\\. Rider')
      ? ['Va']
      : []),
  ])
  const loan = {
    loan_identifier: '12001:' + d.instrument,
    recording_date: d.date,
    loan_amount,
    note_amount: loan_amount,
    note_date,
    end_date,
    lender_name,
    mortgage_type: agree(programs, 'program', false),
    property_address_as_written: address.written,
    borrower_count: null,
    loan_closing_date: null,
    loan_term_months: null,
    note_rate_percent: null,
    interest_rate_type: checked('Adjustable Rate Rider') ? 'Adjustable' : null,
    loan_purpose_type: purpose,
    mers_mortgage_identification_number: min,
    trustee_name: null,
    occupancy: checked('Second Home Rider') ? 'SecondHome' : null,
    lien_priority_type: null,
    condominium_rider_indicator: checked('Condominium Rider') || null,
    planned_unit_development_rider_indicator: checked('Planned Unit Development Rider') || null,
    prepayment_penalty_indicator: null,
  }
  return { loan, address: address.address, parcel, parties }
}
async function mapPreparedRecord({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const d = recording(input, readCaptureBytes, ocr)
  const { loan, address, parcel, parties } = parse(d)
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  const source = 'source_http_request'
  await writeJson(source, d.c.request)
  await link('source_http_request_has_source_document', source, input.capture_documents[d.c.name])
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source)
  }
  await emit('loan', loan)
  await emit('normalized_address', address)
  await link('loan_has_address', 'loan', 'normalized_address')
  await emit('deed', {
    deed_type: 'Mortgage',
    instrument_number: d.instrument,
    book: d.book,
    page: d.page,
  })
  await link('loan_has_deed', 'loan', 'deed')
  if (parcel) {
    await emit('parcel', { parcel_identifier: parcel })
    await link('parcel_has_loan', 'parcel', 'loan')
  }
  for (const [i, [type, value]] of parties.entries()) {
    const name = type + '_' + i
    await emit(type, value, name)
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
