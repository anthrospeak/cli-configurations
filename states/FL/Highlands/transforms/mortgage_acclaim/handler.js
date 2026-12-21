const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(line, extra, city, postal, state = 'FL') {
  const road = upper(line).match(
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?(COUNTY|STATE|US) (RD|HWY) (\d+[A-Z]?)$/,
  )
  const m =
    road ||
    upper(line)
      .replace(/\./g, '')
      .match(
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|PK|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN|X+|TEST)$/.test(m[6] || unit || '') ||
    /\b(?:PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|X+|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|X+|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal)) ||
    (clean(extra) && !unit) ||
    (m[6] && unit && m[6] !== unit)
  )
    throw invalidSourceRecord;
  const suffix = m[4] === 'AV' ? 'AVE' : m[4]
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: suffix[0] + suffix.slice(1).toLowerCase(),
    street_post_directional_text: road ? null : m[5] || null,
    unit_identifier: m[6] || unit || null,
    route_number: road ? road[5] : null,
    city_name: upper(city),
    postal_code: clean(postal),
    plus_four_postal_code: null,
    state_code: state,
    country_code: 'US',
  }
}
function iso(value) {
  const [m, d, y] = value.split('/')
  return [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-')
}
const flat = (value) => value.replace(/\s+/g, ' ').trim()
function unique(values, label, optional = false) {
  const found = [...new Set(values.filter((v) => v != null))]
  if (found.length > 1 || (!optional && !found.length))
    throw Error('Missing or conflicting ' + label)
  return found[0] ?? null
}
function date(value) {
  const [, month, day, year] = value.match(/^([A-Za-z]+) (\d{1,2}), (\d{4})$/) || []
  const m =
    'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'
      .split(' ')
      .indexOf(month?.toUpperCase()) + 1
  const result = [year, String(m).padStart(2, '0'), day?.padStart(2, '0')].join('-')
  if (!m || new Date(result).toISOString().slice(0, 10) !== result) throw invalidSourceRecord;
  return result
}
// Validate the printed dollar amount against the spelled-out obligation, including cents.
function words(n) {
  const ones =
    'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split(
      ' ',
    )
  if (n < 20) return ones[n]
  for (const [scale, unit] of [
    [1000000, 'MILLION'],
    [1000, 'THOUSAND'],
    [100, 'HUNDRED'],
  ]) {
    if (n >= scale) return words(Math.floor(n / scale)) + unit + (n % scale ? words(n % scale) : '')
  }
  return (
    'ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ')[
      Math.floor(n / 10)
    ] + (n % 10 ? ones[n % 10] : '')
  )
}
function principal(texts) {
  const amounts = [],
    spelled = []
  for (const t of texts) {
    if (
      /open[ -]?end mortgage|maximum (?:amount of (?:principal|indebtedness)|lien|principal)|line of credit|credit (?:line|limit)|future advances|reverse mortgage|modification of mortgage|assignment of mortgage/i.test(
        t,
      )
    )
      throw invalidSourceRecord;
    const clauses = [
      ...t.matchAll(
        /(?:Note evidences the legal obligation of each Borrower who signed the Note to pay Lender |(?:owes Lender|indebted to Lender in) the principal sum of )(.{0,350}?)\$\s*([0-9, ]+\. *\d\d)\b/gi,
      ),
    ]
    if (clauses.length !== 1) throw Error('Missing or multiple principal clauses')
    const [, prefix, num] = clauses[0]
    const raw = num.replace(/([,.]) +/g, '$1')
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(raw)) throw Error('Malformed principal')
    const value = Number(raw.replaceAll(',', ''))
    if (!(value > 0 && value < 1e9)) throw Error('Invalid principal')
    amounts.push(value)
    const m =
      prefix.match(/^([A-Z -]+) AND (NO|\d\d)\/100(?:THS)?[ *]*Dollars \(U\.S\.\s*$/i) ||
      prefix.match(/^([A-Z -]+) DOLLARS AND (\d\d) CENTS \(U\.S\.\s*$/i)
    if (m)
      spelled.push(
        m[1].toUpperCase().replace(/[ -]/g, '') + (m[2].toUpperCase() === 'NO' ? '00' : m[2]),
      )
    else if (/ AND O0\/100 Dollars \(U\.S\./i.test(prefix) && texts.length > 1) {
      // A noisy cents glyph is not evidence. Require exact spelled and numeric
      // corroboration from another engine before accepting the clause.
      if (!texts.some((x) => / AND 00\/100 Dollars \(U\.S\./i.test(x)))
        throw Error('Unreadable cents')
    } else if (!/^U\.S\.\s*$/i.test(prefix)) throw Error('Unclear principal words')
  }
  const amount = unique(amounts, 'principal')
  if (
    spelled.length
      ? unique(spelled, 'written principal') !==
        words(Math.floor(amount)) + amount.toFixed(2).slice(-2)
      : amounts.length < 2
  )
    throw invalidSourceRecord;
  return amount
}
function collateral(texts) {
  const sites = []
  if (
    !texts.some((t) => /which (?:currently )?has the address of .{1,160}?Property Address/i.test(t))
  )
    throw invalidSourceRecord;
  for (const text of texts) {
    const blocks = [
      ...text.matchAll(
        /which (?:currently )?has the address of (.{1,160}?)\s*\((?:herein )?["'* ]*Property (?:Address|(?=TOGETHER WITH))/gi,
      ),
    ]
    if (blocks.length !== 1) throw Error('Missing or multiple properties')
    const raw = flat(blocks[0][1].replace(/\[Street\] \[City\]/gi, ''))
    const m = raw.match(/^([^,]+), ([A-Z .'-]+?),? (?:FLORIDA|FL) (338\d\d)(?:-(\d{4}))?$/i)
    if (!m) throw Error('Cannot verify collateral address')
    const street = upper(m[1]).replace(
      /\b(DRIVE|ROAD|AVENUE|CIRCLE|STREET|LANE|BOULEVARD|COURT|TERRACE|PLACE)$/,
      (s) =>
        ({
          DRIVE: 'DR',
          ROAD: 'RD',
          AVENUE: 'AVE',
          CIRCLE: 'CIR',
          STREET: 'ST',
          LANE: 'LN',
          BOULEVARD: 'BLVD',
          COURT: 'CT',
          TERRACE: 'TER',
          PLACE: 'PL',
        })[s],
    )
    const site = {
      ...address(street, '', m[2], m[3]),
      county_name: 'Highlands',
      plus_four_postal_code: m[4] || null,
    }
    for (const match of text.matchAll(/Property Address:\s*(.{1,140}?\b\d{5}(?:-\d{4})?)\b/gi))
      if (upper(match[1]) !== upper(raw)) throw Error('Conflicting collateral header')
    if (/\b(?:CONDOMINIUM UNIT|UNIT NO\.|APARTMENT NO\.)/i.test(text) && !site.unit_identifier)
      throw invalidSourceRecord;
    sites.push({ raw, site })
  }
  unique(
    sites.map((x) => JSON.stringify(x.site)),
    'property',
  )
  return sites[0]
}
function parties(texts) {
  // Only a complete entity occupying the Borrower definition can be a company borrower.
  const businesses = texts.map(
    (t) =>
      t.match(
        /\(A\) ["']Borrower["'] is ([A-Z0-9 &.'-]+(?:LLC|INC|CORP|LLP|LTD)), (?:a|an) [A-Z ]+? (?:limited liability company|corporation|limited liability partnership)(?=[.,]? (?:currently residing at|with an address of|Borrower is the mortgagor))/i,
      )?.[1],
  )
  if (businesses.every(Boolean)) {
    const name = unique(businesses, 'business borrower')
    if (
      !/\b(?:AND|MERS|NOMINEE|LENDER|TRUSTEE|DART|AS|LLC |INC |CORP )\b/i.test(name) &&
      texts.every((t) => [...t.matchAll(/["']Borrower["'] is /gi)].length === 1)
    )
      return [{ name, sunbiz_document_number: null }]
    return []
  }
  const joint = texts.map((t) =>
    t.match(
      /\bBorrower["']? is ([A-Z .'-]+), A SINGLE PERSON, AND ([A-Z .'-]+), A SINGLE PERSON, AS JOINT TENANTS\b/i,
    ),
  )
  const family = texts.map((t) =>
    t.match(
      /the Mortgagor is ([A-Z .'-]+), (?:WIFE AND HUSBAND|HUSBAND AND WIFE), AND ([A-Z .'-]+), A SINGLE PERSON\. \(["']?Borrower/i,
    ),
  )
  const names = family.every(Boolean)
    ? family.map((m) => (m[1] + ' AND ' + m[2]).replaceAll('.', '').toUpperCase())
    : joint.every(Boolean)
      ? joint.map((m) => (m[1] + ' AND ' + m[2]).replaceAll('.', '').toUpperCase())
      : texts.map((t) =>
          t
            .match(
              /(?:\bBorrower["']? is |the Mortgagor(?: is|,) )([A-Z .'-]+), (?:AN? (?:UNMARRIED|MARRIED|SINGLE) PERSON|MARRIED WOMAN|MARRIED MAN|HUSBAND AND WIFE)\b(?!,? AND )/i,
            )?.[1]
            ?.toUpperCase(),
        )
  if (names.some((n) => !n)) return []
  const parts = unique(names, 'borrowers').split(' AND ')
  if (
    !parts.every(
      (n) =>
        /^[A-Z]{2,} (?:[A-Z] )?[A-Z]{2,}(?: III)?$/.test(n) &&
        !/\b(?:TRUST|TRUSTEE|LLC|INC|CORP|ESTATE|BANK|JR|SR|II|OR)\b/.test(n),
    )
  )
    return []
  return parts.map((n) => {
    const suffix_name = n.endsWith(' III') ? 'III' : null
    const parts = n
      .replace(/ III$/, '')
      .split(' ')
      .map((w) => w[0] + w.slice(1).toLowerCase())
    return {
      first_name: parts[0],
      last_name: parts.at(-1),
      middle_name: parts.length === 3 ? parts[1] : null,
      prefix_name: null,
      suffix_name,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    }
  })
}
function extract(pages, instrument) {
  const engines = ['vision', 'livetext', 'tesseract'].filter(
    (k) => pages.length && pages.every((p) => p[k]?.trim()),
  )
  const texts = engines.map((k) => flat(pages.map((p) => p[k]).join(' ')))
  if (
    !texts.length ||
    !texts.every(
      (t) =>
        /\bMORTGAGE\b/.test(t) &&
        /HIGHLANDS CO(?:UNTY|\.)/i.test(t) &&
        /mortgages?, (?:warrant, )?grants?,? and conveys? to/i.test(t),
    )
  )
    throw Error('Unverified Highlands mortgage')
  const find = (re) => texts.flatMap((s) => [...s.matchAll(re)])
  const stamps = find(/FILE#:\s*(\d+) OR BK (\d+) PG (\d+) PAGES: (\d+) (\d+\/\d+\/\d{4})/gi)
  unique(
    stamps.map((m) => m[0]),
    'recording',
  )
  const [, file, book, page, total, recorded] = stamps[0]
  if (
    file !== instrument ||
    pages.length !== Math.min(4, Number(total)) ||
    find(/FILE#[: ]+\s*(\d+)/gi).some((m) => m[1] !== file)
  )
    throw invalidSourceRecord;
  for (let i = 1; i < pages.length; i++) {
    const seq = engines.flatMap((k) => [
      ...flat(pages[i][k]).matchAll(/FILE# (\d+) OR BOOK (\d+)\/PAGE (\d+) PAGE (\d+) of (\d+)/gi),
    ])
    if (
      !seq.length ||
      seq.some(
        (m) =>
          m[1] !== file ||
          m[2] !== book ||
          +m[3] !== +page + i ||
          +m[4] !== i + 1 ||
          m[5] !== total,
      )
    )
      throw Error('Incomplete recording sequence')
  }
  if (new Date(iso(recorded)).toISOString().slice(0, 10) !== iso(recorded))
    throw invalidSourceRecord;
  const amount = principal(texts)
  const { raw, site } = collateral(texts)
  const parcel = unique(
    find(/\b(?:(?:APN #|PIN|Tax\/Parcel #)\s*:|Tax Parcel No\.:?)\s*([A-Z0-9-]+)/gi).map((m) =>
      m[1].toUpperCase().replaceAll('-', ''),
    ),
    'parcel',
    true,
  )
  if (parcel && !/^[ACLS]\d{6}[A-Z0-9]{11}$/.test(parcel)) throw invalidSourceRecord;
  const lender = unique(
    [
      ...find(/\bLender["']? is (.{2,100}?)\.? Lender is (?:a|an) /gi),
      ...find(
        /Security Instrument is given to the (.{2,100}?), (?:and )?whose address is .{1,130}?\(["']?Lender/gi,
      ),
      ...find(
        /679-MERS\. ([A-Z .,&'-]+) organized and existing under the laws of .{2,250}?\(herein ["']?Lender/gi,
      ),
    ].map((m) => m[1]),
    'lender',
  )
  const noteDates = find(/\bnote dated ([a-z]+ \d{1,2}, \d{4})/gi).map((m) => date(m[1]))
  if (texts.every((t) => /note dated the same date as this Security Instrument/i.test(t)))
    noteDates.push(
      ...find(/Document Date: (\d\d-\d\d-\d{4}) PARTIAL CLAIM MORTGAGE/gi).map((m) =>
        iso(m[1].replaceAll('-', '/')),
      ),
    )
  if (texts.every((t) => /note dated the same date as this Security Instrument/i.test(t)))
    noteDates.push(
      ...find(/SUBORDINATE MORTGAGE .{0,50}is given on ([a-z]+ \d{1,2}, *\d{4})/gi).map((m) =>
        date(m[1].replace(/, */, ', ')),
      ),
    )
  const note = unique(noteDates, 'note date', true)
  if (note && new Date(note).toISOString().slice(0, 10) !== note) throw invalidSourceRecord;
  const end = unique(
    find(/(?:not later than|due and payable on) ([a-z]+ \d{1,2}, \d{4})/gi).map((m) => date(m[1])),
    'maturity',
    true,
  )
  if ((note && note > iso(recorded)) || (end && end <= (note || iso(recorded))))
    throw Error('Inconsistent mortgage dates')
  const min = unique(
    find(/\bMIN:? (\d{7}-?\d{10}-?\d)(?!\d)/gi).map((m) => m[1].replaceAll('-', '')),
    'MIN',
    true,
  )
  const borrowers = parties(texts)
  if (borrowers.some((p) => p.name && upper(p.name) === upper(lender)))
    throw Error('Ambiguous borrower role')
  const checked = (label) =>
    texts.every((t) => new RegExp('(?:^| )\\[?[x×]\\]? ' + label, 'i').test(t))
  const loan = {
    loan_identifier: '12055:' + file,
    loan_amount: amount,
    note_amount: amount,
    note_date: note,
    end_date: end,
    recording_date: iso(recorded),
    lender_name: lender,
    borrower_count: borrowers.length || null,
    property_address_as_written: raw,
    mers_mortgage_identification_number: min,
    planned_unit_development_rider_indicator: checked('Planned Unit Development Rider') || null,
    condominium_rider_indicator: checked('Condominium Rider') || null,
    prepayment_penalty_indicator: checked('Prepayment Penalty') || null,
    interest_rate_type: checked('Adjustable Rate Rider') ? 'Adjustable' : null,
    occupancy: checked('Second Home Rider') ? 'SecondHome' : null,
    mortgage_type: texts.every((t) =>
      /Modified for FHA|FHA Case (?:Number|No\.)|FHA Florida Mortgage/i.test(t),
    )
      ? 'Fha'
      : null,
    lien_priority_type: texts.every((t) => /FLORIDA - SECOND MORTGAGE/i.test(t))
      ? 'SecondLien'
      : null,
    loan_term_months: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    trustee_name: null,
    note_rate_percent: null,
  }
  return {
    loan,
    site,
    parcel,
    borrowers,
    deed: { deed_type: 'Mortgage', instrument_number: file, book, page },
  }
}
async function mapPreparedRecord({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const c = input.captures,
    request = c.captures[0]?.request,
    q = request?.multiValueQueryString
  const url = 'https://acclaim.highlandsclerkfl.gov/AcclaimWeb/Image/PrintDocument'
  if (
    c.captures.length !== 1 ||
    c.captures[0].name !== 'instrument' ||
    request?.method !== 'GET' ||
    request.url !== url ||
    Object.keys(q || {}).join() !== 'transactionItemId' ||
    !Array.isArray(q.transactionItemId) ||
    q.transactionItemId.length !== 1 ||
    !/^\d+$/.test(q.transactionItemId[0]) ||
    c.sourceUrl !== url + '?transactionItemId=' + q.transactionItemId[0] ||
    !/^\d+$/.test(c.request_identifier)
  )
    throw invalidSourceRecord;
  const pages = ocr(readCaptureBytes('instrument'), { pages: 4, engines: true })
  const { loan, site, parcel, borrowers, deed } = extract(pages, c.request_identifier)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.instrument,
  )
  await emit('loan', loan)
  await emit('normalized_address', site)
  await link('loan_has_address', 'loan', 'normalized_address')
  await emit('deed', deed)
  await link('loan_has_deed', 'loan', 'deed')
  if (parcel) {
    await emit('parcel', { parcel_identifier: parcel })
    await link('parcel_has_loan', 'parcel', 'loan')
  }
  for (const [i, p] of borrowers.entries()) {
    const type = p.name ? 'company' : 'person',
      name = type + '_' + (i + 1)
    await emit(type, p, name)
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
