import { load } from 'cheerio'
const base = 'https://search.citrusclerk.org/LandmarkWeb/'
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
  const bookPage = /^OR (\d+) \/ (\d+)$/.exec(one('Book/Page'))
  const instrument = one('Instrument #'),
    date = iso(one('Record Date').split(' ')[0]),
    kind = one('Doc Type'),
    count = Number(one('Page Count'))
  if (
    ids.length !== 1 ||
    !bookPage ||
    !/^\d+$/.test(instrument) ||
    !dateOk(date) ||
    !/^MORTGAGE(?: NO INTAN TAX| NO MTG DOC)?$/.test(kind) ||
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
// An index amount is only a cross-check. Uniform forms require words and figures.
// A private instrument must explicitly name the sum of the contemporaneous note.
function principal(texts, d) {
  const amounts = []
  for (const text of texts) {
    if (
      /loan modification agreement|HELOC|readvanced|credit (?:limit|line)|line of credit|revolving credit|maximum principal|open.end mortgage|reverse mortgage/i.test(
        text,
      )
    )
      throw Error('Not a fixed principal mortgage')
    for (const m of text.matchAll(
      /in consideration of the sum of (\$[\d,.]+) named in the promissory note of even date herewith/gi,
    )) {
      const value = money(m[1])
      if (value <= 0 || !d.one('Consideration') || money(d.one('Consideration')) !== value)
        throw Error('Uncorroborated principal')
      amounts.push(value)
    }
    const statements = [
      ...text.matchAll(
        /\bpromissory note (?:signed by [A-Z]+ and )?dated\b.{0,900}?\b(?:owes|to pay) Lender (.{1,340}?) Dollars\s*\(U\.S[.,]\s*\$§?\s*([\d, ]+\.\s*\d\s*\d)(?!\d)/gi,
      ),
    ]
    for (const m of statements) {
      const value = money(m[2])
      if (!(value > 0) || !Number.isSafeInteger(Math.round(value * 100)))
        throw Error('Invalid note amount')
      // Asterisks pad the amount field. Require a legible written reading, and
      // still check every numeric reading below when padding obscures words.
      if (/\*[A-Z]|[A-Z]\*/i.test(m[1]) && !/\bAND\s+(?:NO|\d{1,2})\s*\/\s*100\b/i.test(m[1])) continue
      const words = key(m[1].split(/\bAND\b/i)[0])
      if (/\bAND\b/i.test(m[1]) && !/\bAND\s+(?:NO|\d{1,2})\s*\/\s*100[\s*]*$/i.test(m[1]))
        throw Error('Ambiguous written cents')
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
  if (check && money(check) !== amount) throw invalidSourceRecord;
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

  for (const text of texts) {
    const matches = [
      ...text.matchAll(
        /(?:which currently has the address of |County of Citrus, State of Florida, to wit: )(.{1,155}?)\s*,?\s*(Florida|FL) (\d{5}(?:-\d{4})?)(?=[^a-z0-9]{0,9}(?:Property Address|Parcel ID No))/gi,
      ),
    ]
    if (
      matches.length !==
      (
        text.match(
          /which currently has the address of |County of Citrus, State of Florida, to wit: /gi,
        ) || []
      ).length
    )
      throw invalidSourceRecord;
    for (const m of matches) {
      const written = clean(
        m[1].replace(/[\[(](?:Street|City)[\])j]/gi, ' ').replace(/\s+,/g, ','),
      ).replace(/,$/, '')
      const a =
        /^([1-9]\d*) (?:(NE|NW|SE|SW|N|S|E|W) )?([A-Z0-9 '\-]+?) (Ave|Rd|Dr|St|Blvd|Ct|Pl|Ln|Way|Cir|Ter|Trl|Pkwy|Loop|Pt|Path)(?: (NE|NW|SE|SW|N|S|E|W))?(?:,? (?:Unit|Apt|Ste|#) *([A-Z0-9-]+))?,? ([A-Za-z '\-]+)$/i.exec(
          written,
        )
      if (
        !a ||
        !/^(?:344|346)\d\d/.test(m[3]) ||
        !/[A-Z]/i.test(a[3]) ||
        /^(?:X+|NA|0+|TEST)$/i.test(a[6] || '') ||
        /\b(?:UNDETERMINED|TBA|NO NAME|NO CITY|NO STREET|PRIVATE|NO SITUS|MULTIPLE|MISSING|INVALID|NOT LISTED)\b/i.test(
          a[3] + ' ' + a[7],
        ) ||
        /\b(NOT PROVIDED|NOT ASSIGNED|PENDING|MASKED|TEST|UNDISCLOSED|UNK(?:NOWN)?|UNAVAILABLE|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NO ADDRESS|REDACTED|WITHHELD|EXEMPT|CONFIDENTIAL|N\/A|NOT AVAILABLE|APT|UNIT|SUITE|STE)\b/i.test(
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
        county_name: 'Citrus',
        street_number: a[1],
        street_name: a[3].toUpperCase(),
        street_suffix_type: a[4][0].toUpperCase() + a[4].slice(1).toLowerCase(),
        street_pre_directional_text: a[2]?.toUpperCase() || null,
        street_post_directional_text: a[5]?.toUpperCase() || null,
        unit_identifier: a[6]?.toUpperCase() || null,
        city_name: city.toUpperCase(),
        postal_code: zip[0],
        plus_four_postal_code: zip[1] || null,
        route_number: null,
      }
      const separator = /,\s*(?:Florida|FL) \d{5}/i.test(m[0]) || /,\s*\[Street/i.test(m[1]) ? ', ' : ' '
      sites.push({ address, written: written + separator + m[2] + ' ' + m[3] })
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
      (m) => m[1].split(/,? currently\s*residing\s*at/i)[0],
    ),
  )
  const borrower = agree(definitions.map(key), 'borrower definition', false)
  if (!borrower) return []
  const names = d.values('Grantor')
  const grantees = d.values('Grantee').map(key)
  const borrowers = []
  const defined = borrower
    .replace(
      / (?:HUSBAND AND WIFE|WIFE AND HUSBAND|AN? (?:UNMARRIED|SINGLE|MARRIED) (?:PERSON|MAN|WOMAN))$/,
      '',
    )
    .split(' AND ')
    .map((n) => n.split(' AKA '))
  const listed = names.map((n) => {
    const [last, ...rest] = key(n).split(' ')
    return [...rest, last].join(' ')
  })
  for (const name of names) {
    if (
      grantees.includes(key(name)) ||
      /\b(?:MERS|TRUST|TRUSTEE|ESTATE|ET AL|JR|SR|II|III|IV)\b/.test(key(name))
    )
      return []
    if (/\b(?:INC|CORP|LLC|LP|LTD|CORPORATION)$/.test(key(name))) {
      if (
        !grantees.length ||
        names.length !== 1 ||
        borrower !== key(name) ||
        /\b(?:MORTGAGE ELECTRONIC REGISTRATION SYSTEMS|DBA|AKA|AND)\b/.test(borrower)
      )
        return []
      return [['company', { name, sunbiz_document_number: null }]]
    }
  }
  if (listed.sort().join('|') !== defined.flat().sort().join('|'))
    throw Error('Mortgage borrower conflict')
  for (const name of names) {
    const parts = key(name).split(' ')
    if (!defined.some(([n]) => n === [...parts.slice(1), parts[0]].join(' '))) continue
    if (!/^[A-Z]+ [A-Z]+(?: [A-Z]+)?$/.test(name)) return []
    const [last_name, first_name, middle_name] = parts.map((w) => w[0] + w.slice(1).toLowerCase())
    borrowers.push([
      'person',
      {
        last_name,
        first_name,
        middle_name: middle_name || null,
        prefix_name: null,
        suffix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ])
  }
  return borrowers
}
function parse(texts, d) {
  if (
    texts.some((t) =>
      /\b(?:loan modification agreement|HELOC|line of credit|credit limit|reverse mortgage)\b/i.test(t),
    )
  )
    throw Error('Modification or credit instrument is not an original fixed principal loan')
  if (texts.some((t) => /\bCOUNTY OF (?!CITRUS\b)[A-Z]/i.test(t)))
    throw Error('Conflicting property county')
  if (!texts.some((t) => /\bMORTGAGE\b/i.test(t) && /\bCOUNTY OF CITRUS\b/i.test(t)))
    throw Error('Missing Citrus mortgage')
  const loan_amount = principal(texts, d)
  const address = site(texts)
  const dates = (pattern) => texts.flatMap((t) => [...t.matchAll(pattern)].map((m) => parseDate(m[1])))
  const even = texts.some((t) => /promissory note of even date herewith/i.test(t))
  const executions = even
    ? texts.flatMap((t) =>
        [
          ...t.matchAll(
            /This Mortgage, executed this (\d{1,2})(?:st|nd|rd|th) day of ([a-z]+), (\d{4})/gi,
          ),
        ].map((m) => parseDate(m[2] + ' ' + m[1] + ', ' + m[3])),
      )
    : []
  const note_date = agree(
    [
      ...executions,
      ...dates(/promissory note (?:signed by \w+ and )?dated ([a-z]+ \d{1,2}\s*,? \d{4})/gi),
    ],
    'note date',
  )
  const end_date = agree(
    [
      ...dates(/in full not later than ([a-z]+ \d{1,2}\s*,? \d{4})/gi),
      ...texts.flatMap((t) =>
        [...t.matchAll(/maturity date of ([a-z]+ \d{1,2})(?:st|nd|rd|th)?, (\d{4})/gi)].map((m) =>
          parseDate(m[1] + ', ' + m[2]),
        ),
      ),
    ],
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
          (m) => key(m[1]).replace(/ ISAOA$/, ''),
        ),
      )
      .concat(
        texts.flatMap((t) =>
          [
            ...t.matchAll(
              /party of the first part and (.{2,100}?), whose address is:.{3,135}?hereinafter called the Mortgagee/gi,
            ),
          ].map((m) => key(m[1])),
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
        /\b(?:PIN|APN|Parcel ID)(?: No\.?| #)?\s*:\s*(\d{2}E-?\d{2}S-?\d{2}(?:-?[A-Z0-9]{4})?(?:[ -][A-Z0-9]{5})?[ -][A-Z0-9]{4}|\d{7})\b/gi,
      ),
    ].map((m) => m[1]),
  )
  const parcel = agree(parcels, 'printed parcel', false)
  // The form's boxed X is read as & by both engines. Only accept this glyph
  // in the rider grid, immediately preceding the named rider, in both readings.
  const pud =
    texts.length >= 2 &&
    texts.every((t) => /1-4 Family Rider (?:&|X|×|☒) Planned Unit Development Rider/i.test(t))
  const va = texts.some((t) => /DEPARTMENT OF VETERANS AFFAIRS/i.test(t) && /X VA Rider/i.test(t))
  const fha = texts.some((t) => /\bFHA (?:Case|Florida Mortgage|Mortgage)|Modified for FHA\b/i.test(t))
  if (va && fha) throw Error('Conflicting loan program')
  const priority = agree(
    texts.flatMap((t) =>
      [...t.matchAll(/THIS IS A (FIRST|SECOND|THIRD|FOURTH) MORTGAGE/gi)].map(
        (m) => m[1][0].toUpperCase() + m[1].slice(1).toLowerCase() + 'Lien',
      ),
    ),
    'lien priority',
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
  const loan = {
    loan_identifier: '12017:' + d.instrument,
    recording_date: d.date,
    loan_amount,
    note_amount: loan_amount,
    note_date,
    end_date,
    lender_name: lender_name || null,
    mortgage_type: va ? 'Va' : fha ? 'Fha' : null,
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
    lien_priority_type: priority,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: pud || null,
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
    input.captures.sourceUrl !== base + 'Document/GetDocumentInformation' ||
    input.captures.request_identifier != null ||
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
      !Object.values(q).every(Array.isArray) ||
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
    // Every Citrus image carries the CFN, OR book/page, date and sequence number.
    const stamps = Object.values(result).map((s) => clean(s).slice(0, 200))
    const ids = stamps.flatMap((s) => [
      ...s.matchAll(
        /Official Records Citrus County FL.{0,90}?#(\d+) BK: *(\d+) PG: *(\d+) (\d\d?\/\d\d?\/\d{4}) \d+:\d+ [AP]M (\d+) Receipt:/gi,
      ),
    ])
    if (
      !ids.length ||
      ids.some(
        (m) =>
          m[1] !== d.instrument ||
          m[2] !== d.book ||
          +m[3] !== +d.page + n - 1 ||
          iso(m[4]) !== d.date ||
          +m[5] !== n,
      )
    )
      throw invalidSourceRecord;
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
  // One uniform form breaks immediately before "Lender" at the page boundary.
  const joined = texts.map((t) =>
    t
      .replace(
        /to pay FLORIDA--Single Family--Fannie Mae\/Freddie Mac UNIFORM INSTRUMENT .{0,90}?Page \d+ of \d+ Official Records Citrus County FL.{0,250}? INT TAX PD \$[\d,.]+ [A-Z0-9]+ Lender /g,
        'to pay Lender ',
      )
      .replace(/County of Ci trus:/gi, 'County of Citrus:'),
  )
  const { loan, address, parcel, parties } = parse(joined, d)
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
