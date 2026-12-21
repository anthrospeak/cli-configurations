import { load } from 'cheerio'
const base = 'https://landmark.clayclerk.com/LandmarkWeb/'
const dateOk = (d) =>
  typeof d === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d
const iso = (d) => d.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2')
function record(text, load) {
  const $ = load(text)
  function values(label) {
    const t = $('td.boldTD').filter((_, el) => $(el).text().trim() === label)
    if (t.length > 1) throw Error('Conflicting Clerk detail for ' + label)
    return (t.next('td').html() || '')
      .split(/<br\s*\/?>/i)
      .map((s) => $('<div>').html(s).text().replace(/\s+/g, ' ').trim())
      .filter(Boolean)
  }
  function one(label) {
    const parts = values(label)
    if (parts.length > 1) throw Error('Ambiguous ' + label)
    return parts[0] || ''
  }
  const ids = [...text.matchAll(/var docId = '(\d+)'/g)]
  const bookPage = /^O (\d+) \/ (\d+)$/.exec(one('Book/Page'))
  const instrument = one('Instrument #'),
    date = iso(one('Record Date').split(' ')[0]),
    kind = one('Doc Type'),
    count = Number(one('Number of Pages'))
  if (
    ids.length !== 1 ||
    !bookPage ||
    !/^\d+$/.test(instrument) ||
    !dateOk(date) ||
    !/^MORTGAGE(?:-DOC ONLY|-EXEMPT DOC & ITAX|-INTANGIBLE TAX ONLY)?$/.test(kind) ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 1000
  )
    throw invalidSourceRecord;
  return {
    id: ids[0][1],
    instrument,
    date,
    kind,
    book: bookPage[1],
    page: bookPage[2],
    count,
    values,
    one,
  }
}
const clean = (s) => s.trim().replace(/\s+/g, ' ')
const key = (s) => clean(s.toUpperCase().replace(/[^A-Z0-9]/g, ' '))
function agree(values, label, required = true) {
  const items = [...new Set(values)]
  if (items.length > 1 || (!items.length && required)) throw Error('Missing or conflicting ' + label)
  return items[0] ?? null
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
    'ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ')[Math.floor(n / 10)] +
    (n % 10 ? ' ' + small[n % 10] : '')
  )
}
function money(raw) {
  const value = raw.replace(/\s/g, '')
  if (!/^\$?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d\d$/.test(value)) throw Error('Malformed amount')
  return Number(value.replace(/[$,]/g, ''))
}
// An index amount is a cross-check only. Require both forms of the principal in the Note clause.
function principal(texts, d) {
  const amounts = []
  for (const text of texts) {
    if (
      /credit (?:limit|line)|line of credit|revolving credit|maximum principal|open.end mortgage|reverse mortgage/i.test(
        text,
      )
    )
      throw Error('Not a fixed principal mortgage')
    const statements = [
      ...text.matchAll(
        /\bpromissory note (?:signed by [A-Z]+ and )?dated\b.{0,900}?\b(?:owes|to pay) Lender (.{1,340}?)\s*Dollars\s*\(U\.S[.,]\s*\$§?\s*([\d, ]+\.\s*\d\s*\d)(?!\d)/gi,
      ),
    ]
    for (const m of statements) {
      const value = money(m[2])
      if (!(value > 0) || !Number.isSafeInteger(Math.round(value * 100)))
        throw Error('Invalid note amount')
      const words = key(m[1].split(/\bAND\b/i)[0])
      const fraction = /\bAND\s+(\d{1,2}|NO)\s*\//i.exec(m[1])
      if (
        words !== spelled(Math.floor(value)) ||
        (fraction && (Number(fraction[1]) || 0) !== Math.round(value * 100) % 100)
      )
        throw Error('Conflicting written principal')
      amounts.push(value)
    }
  }
  const amount = agree(amounts, 'principal on scan')
  for (const text of texts) {
    for (const m of text.matchAll(
      /(?:Dollars\s*\(U\.S[.,]|principal (?:sum|amount)(?: of)?)\s*\$§?\s*([\d, ]+\.\s*\d\s*\d)/gi,
    )) {
      if (money(m[1]) !== amount) throw invalidSourceRecord;
    }
  }
  const check = d.one('Consideration')
  if (check && money(check) > 0 && money(check) !== amount)
    throw invalidSourceRecord;
  return amount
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
        m[1].replace(/[\[(](?:Street|City)[\])j]/gi, ' ').replace(/\s+,/g, ','),
      ).replace(/,$/, '')
      const a =
        /^([1-9]\d*) (?:(NE|NW|SE|SW|N|S|E|W) )?([\w '\-]+?) (Ave|Rd|Dr|St|Blvd|Ct|Pl|Ln|Way|Cir|Ter|Trl|Pkwy|Loop|Lane|Avenue|Drive|Road|Street|Court|Place|Circle|Terrace|Trail|Boulevard|Parkway)(?: (NE|NW|SE|SW|N|S|E|W))?(?:,? (?:Unit|Apt|Ste|#) *([A-Z0-9-]+))?,? ([A-Za-z1 '\-]+)$/i.exec(
          written,
        )
      if (
        !a ||
        !/^3[2-4]\d{3}/.test(m[3]) ||
        !/[A-Z]/i.test(a[3]) ||
        /\b(UNK(?:NOWN)?|UNAVAILABLE|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NO ADDRESS|REDACTED|WITHHELD|EXEMPT|CONFIDENTIAL|N\/A|NOT AVAILABLE|APT|UNIT|SUITE|STE)\b/i.test(
          a[3] + ' ' + a[7] + ' ' + (a[6] || ''),
        )
      )
        throw invalidSourceRecord;
      const city = a[7]
      if (!/^[A-Za-z][A-Za-z '\-]+$/.test(city) || /^(NA|X+)$/i.test(city) || /^(NA|X+)$/i.test(a[3]))
        throw Error('Unreadable city')
      const zip = m[3].split('-')
      const address = {
        country_code: 'US',
        state_code: 'FL',
        county_name: 'Clay',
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
function borrowerLinks(texts, d) {
  const definitions = texts.flatMap((t) =>
    [...t.matchAll(/\([AB]\) ["']?Borrower["'*]?\s*is (.{1,350}?) Borrower is the mortgagor/gi)].map(
      (m) => m[1].split(/,? currently residing at/i)[0],
    ),
  )
  const companies = definitions.map(key)
  const borrower = agree(
    definitions.map((s) =>
      key(
        s
          .replace(/,? (?:HUSBAND AND WIFE|WIFE AND HUSBAND)$/i, '')
          .replace(/, (?!AN? (?:UNMARRIED|SINGLE|MARRIED) |JR|SR|II|III|IV)/gi, ' AND '),
      ),
    ),
    'borrower definition',
    false,
  )
  if (!borrower) return []
  const names = d.values('Grantor')
  const grantees = d.values('Grantee').map(key)
  const borrowers = [],
    listed = []
  if (!names.length) return []

  for (const name of names) {
    if (grantees.includes(key(name)) || /\b(?:MERS|TRUST|TRUSTEE|ESTATE|ET AL)\b/.test(key(name)))
      return []
    if (/\b(?:INC|CORP|LLC|LP|LTD|CORPORATION)$/.test(key(name))) {
      if (
        names.length !== 1 ||
        !companies.length ||
        companies.some((c) => c !== key(name)) ||
        !grantees.length ||
        /\b(?:MERS|MORTGAGE ELECTRONIC REGISTRATION SYSTEMS)\b/.test(key(name))
      )
        return []
      return [['company', { name, sunbiz_document_number: null }]]
    }
    const person =
      /^([A-Z'-]+(?: [A-Z'-]+)?),\s*([A-Z'-]+)(?: ([A-Z'-]+(?: (?!JR$|SR$|II$|III$|IV$)[A-Z'-]+)?))?(?: (JR|SR|II|III|IV))?$/.exec(
        name,
      )
    if (!person) return []
    const title = (w) => (w ? w.toLowerCase().replace(/(^|[ '-])[a-z]/g, (x) => x.toUpperCase()) : null)
    const surname = person[1].replace(' ', '-')
    const last_name = title(
        definitions.some((s) => s.toUpperCase().includes(surname)) ? surname : person[1],
      ),
      first_name = title(person[2])
    const trailing = /^(?:JR|SR|II|III|IV)$/.test(person[3])
    const suffix = person[4] || (trailing ? person[3] : null)
    const middle_name = trailing ? null : title(person[3])
    listed.push(key([first_name, middle_name, last_name, suffix].filter(Boolean).join(' ')))
    borrowers.push([
      'person',
      {
        last_name,
        first_name,
        middle_name: middle_name || null,
        prefix_name: null,
        suffix_name: suffix && (/^[JS]/.test(suffix) ? title(suffix) + '.' : suffix),
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ])
  }
  const defined = borrower
    .replace(
      / (?:HUSBAND AND WIFE|WIFE AND HUSBAND|AN? (?:UNMARRIED|SINGLE|MARRIED) (?:PERSON|MAN|WOMAN))$/,
      '',
    )
    .split(' AND ')
    .sort()
  listed.sort()
  if (defined.join('|') !== listed.join('|')) throw Error('Mortgage borrower conflict')
  return borrowers
}
function parse(texts, d) {
  if (texts.some((t) => /\bCOUNTY OF (?!CLAY\b)[A-Z]/i.test(t)))
    throw Error('Conflicting property county')
  if (!texts.some((t) => /\bMORTGAGE\b/i.test(t) && /\bCOUNTY OF CLAY\b/i.test(t)))
    throw Error('Missing Clay mortgage')
  const address = site(texts)
  const loan_amount = principal(texts, d)
  const dates = (pattern) => texts.flatMap((t) => [...t.matchAll(pattern)].map((m) => parseDate(m[1])))
  const note_date = agree(
    dates(/promissory note (?:signed by \w+ and )?dated ([a-z]+ \d{1,2}\s*,? \d{4})/gi),
    'note date',
  )
  const end_date = agree(
    dates(/in full not later than ([a-z]+ \d{1,2}\s*,? \d{4})/gi),
    'maturity',
    false,
  )
  if (note_date > d.date || (end_date && end_date <= note_date)) throw invalidSourceRecord;
  // A noisy LLC suffix is accepted only when a second reading and the Clerk agree.
  const grantees = d.values('Grantee')
  const lender = agree(
    texts
      .flatMap((t) =>
        [...t.matchAll(/\([A-Z]{1,2}\) ["']?Lender["'*]?\s*is (.{2,130}?)\.? Lender is a[n]? /gi)].map(
          (m) => key(m[1]),
        ),
      )
      .map((n) =>
        n.endsWith(' LIC') &&
        grantees.some((g) => key(g) === n.slice(0, -3) + 'LLC') &&
        texts.some((t) => key(t).includes('LENDER IS ' + n.slice(0, -3) + 'LLC LENDER IS'))
          ? n.slice(0, -3) + 'LLC'
          : n,
      ),
    'lender',
    false,
  )
  let lender_name =
    lender &&
    d
      .values('Grantee')
      .find(
        (n) => key(n) === lender && !/^(MERS|MORTGAGE ELECTRONIC REGISTRATION SYSTEMS)\b/.test(lender),
      )
  if (lender && !lender_name && lender.includes(' DBA ')) {
    const names = lender
      .split(' DBA ')
      .map((part) =>
        grantees.find(
          (g) => key(g) === part && !/^(MERS|MORTGAGE ELECTRONIC REGISTRATION SYSTEMS)\b/.test(part),
        ),
      )
    if (names.length === 2 && names.every(Boolean)) lender_name = names.join(' dba ')
  }
  if (lender && !lender_name) throw Error('Lender not corroborated by Clerk')
  const parties = borrowerLinks(texts, d)
  const min = agree(
    texts.flatMap((t) =>
      [...t.matchAll(/\bMIN\s*[:#]?\s*(\d(?:[ -]?\d){17})\b/gi)].map((m) => m[1].replace(/\D/g, '')),
    ),
    'MIN',
    false,
  )
  if (
    min &&
    [...min].reverse().reduce((sum, n, i) => {
      const digit = Number(n) * (i % 2 ? 2 : 1)
      return sum + (digit > 9 ? digit - 9 : digit)
    }, 0) % 10
  )
    throw Error('Invalid MIN checksum')
  const parcels = texts.flatMap((t) =>
    [
      ...t.matchAll(
        /\b(?:A\.?P\.?N\.?|P\.?I\.?N\.?|Parcel(?: ID| Identification| Number)?|Tax ID)\s*(?:#|No\.?)?\s*:?\s*(\d{2}[- ]?\d{2}[- ]?\d{2}[- ]?\d{6}[- ]?\d{3}[- ]?\d{2})\b/gi,
      ),
    ].map((m) => m[1]),
  )
  if (d.one('Parcel')) parcels.push(d.one('Parcel'))
  const parcel = agree(
    parcels.map((v) => {
      const m = /^(\d{2})[- ]?(\d{2})[- ]?(\d{2})[- ]?(\d{6})[- ]?(\d{3})[- ]?(\d{2})$/.exec(v)
      if (!m) throw Error('Ambiguous parcel on mortgage')
      return m.slice(1).join('-')
    }),
    'mortgage parcel',
    false,
  )
  const purpose = agree(
    texts.flatMap((t) =>
      [
        ...t.matchAll(
          /\b(?:this (?:is a |is an? )?|a )(purchase money mortgage|refinance of (?:an? )?existing loan)\b/gi,
        ),
      ].map((m) => (/^purchase/i.test(m[1]) ? 'Purchase' : 'Refinance')),
    ),
    'loan purpose',
    false,
  )
  const programs = texts.flatMap((t) => [
    ...(/\bFHA (?:Case|Florida Mortgage|Mortgage)|Modified for FHA\b/i.test(t) ? ['Fha'] : []),
    ...(/MODIFIED FOR DEPARTMENT OF VETERANS AFFAIRS|VA Assumption Policy Rider|(?:^|\s)[×☒X]\s*V\.?A\.? Rider/i.test(
      t,
    )
      ? ['Va']
      : []),
  ])
  const loan = {
    loan_identifier: '12019:' + d.instrument,
    recording_date: d.date,
    loan_amount,
    note_amount: loan_amount,
    note_date,
    end_date,
    lender_name: lender_name || null,
    mortgage_type: agree(programs, 'loan program', false),
    property_address_as_written: address.written,
    borrower_count: null,
    loan_closing_date: null,
    loan_term_months: null,
    note_rate_percent: null,
    interest_rate_type: null,
    loan_purpose_type: purpose,
    mers_mortgage_identification_number: min,
    trustee_name: null,
    occupancy: null,
    lien_priority_type: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
    prepayment_penalty_indicator: null,
  }
  return { loan, address: address.address, parcel, parties }
}
async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures,
    detail = captures.find((c) => c.name === 'record')
  const d = record(await readCapture('record'), load)
  const pages = Math.min(4, d.count)
  if (
    captures.length !== 1 + pages ||
    detail?.request?.method !== 'POST' ||
    detail.request.url !== base + 'Document/GetDocumentInformation' ||
    detail.request.body !== 'id=' + d.id
  )
    throw invalidSourceRecord;
  const readings = []
  for (let n = 1; n <= pages; n++) {
    const name = 'page-' + n,
      req = captures.find((c) => c.name === name)?.request,
      q = req?.multiValueQueryString
    if (
      req?.method !== 'GET' ||
      req.url !== base + 'Document/GetDocumentImage' ||
      !q ||
      Object.keys(q).length !== 5 ||
      Object.entries({
        documentId: d.id,
        index: '0',
        pageNum: String(n),
        type: 'normal',
        rotate: '0',
      }).some(([k, v]) => q[k]?.length !== 1 || q[k][0] !== v)
    )
      throw invalidSourceRecord;
    const bytes = readCaptureBytes(name)
    if (
      bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      bytes.subarray(-12).toString('hex') !== '0000000049454e44ae426082'
    )
      throw Error('Incomplete PNG')
    const result = ocr(bytes, { engines: true, pages: 1 })[0]
    const stamps = Object.values(result).map((s) => clean(s).slice(0, 200))
    if (!stamps.some((t) => /BK:\s*\d+\s*PG:\s*\d+/.test(t))) throw Error('Missing scan page stamp')
    for (const text of stamps) {
      for (const m of text.matchAll(/BK:\s*(\d+)\s*PG:\s*(\d+)/g))
        if (m[1] !== d.book || +m[2] !== +d.page + n - 1) throw Error('Wrong recorded page')
    }
    if (n === 1) {
      const identified = stamps.flatMap((t) => [
        ...t.matchAll(
          /C[FE]N\s*#\s*(\d+).*?Pages\s+1\s*\/\s*(\d+),? Recorded\s+(\d{1,2})\/(\d{1,2})\/(\d{4})/gi,
        ),
      ])
      if (
        !identified.length ||
        identified.some(
          (m) =>
            m[1] !== d.instrument ||
            m[5] + '-' + m[3].padStart(2, '0') + '-' + m[4].padStart(2, '0') !== d.date ||
            +m[2] !== d.count,
        )
      )
        throw invalidSourceRecord;
    }
    readings.push(result)
  }
  const texts = Object.keys(readings[0]).map((k) =>
    clean(
      readings
        .map((r) => r[k] || '')
        .join(' ')
        .replace(/[“”]/g, '"')
        .replace(/[’‘]/g, "'"),
    ),
  )
  const { loan, address, parcel, parties } = parse(texts, d)
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  const sources = []
  for (const c of [detail, ...captures.filter((c) => c !== detail)]) {
    const name = 'source_http_request_' + sources.length
    sources.push(name)
    await writeJson(name, c.request)
    await link('source_http_request_has_source_document', name, input.capture_documents[c.name])
  }
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    for (const source of sources) await link(type + '_has_source_http_request', name, source)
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
