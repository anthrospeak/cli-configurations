import { load } from 'cheerio'
const base = 'https://acclaim.srccol.com/AcclaimWeb/'
function iso(value) {
  const [m, d, y] = value.split('/')
  return [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-')
}
function detail($) {
  $('script,style').remove()
  const t = $('body').text().replace(/\s+/g, ' ')
  const record = t.match(
    /Record Date:\s*(\d+\/\d+\/\d{4}) (?:\d+:\d+:\d+ [AP]M )?Book Type:\s*OR - Official Records\s+Book \/ Page:\s*(\d+\/\d+)\s+Instrument Number:\s*(\d+)\b/,
  )
  if (
    !record ||
    !/Doc Type:\s*MTG - MORTGAGE\s+Mortgagor:/.test(t) ||
    $('#hdnInstrumentNumber').val() !== record[3]
  )
    throw invalidSourceRecord;
  return {
    request_identifier: $('#hdnTransactionItemId').val(),
    instrument: record[3],
    book_page: record[2],
    recorded: iso(record[1]),
  }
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
        /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9 '-]+?) (ST|RD|DR|LN|AVE?|TRL|CT|PL|WAY|CIR|TER|BLVD|PKWY|PARK|RDG|HTS|CRES|VW|LOOP|RUN|CV|PT|PASS|XING|TRCE|BND|WALK|HWY|PATH|GLN|LNDG|SQ|PLZ|ROW)(?: (N|S|E|W|NE|NW|SE|SW))?(?: (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/,
      )
  const unit = upper(extra).match(/^(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/)?.[1]
  const placeholder =
    /\b(?:N\/?A|UNK(?:NOWN)?|TBD|UNAVAILABLE|UNASSIGNED|UNNAMED|NONE|NULL|REDACTED|PRIVATE|MISSING|NOT APPLICABLE|TBA|CONFIDENTIAL|EXEMPT|WITHHELD|VACANT|NO ADDRESS|NOT ASSIGNED|NO SITUS|X{2,})\b/
  if (
    !m ||
    /^(?:0+|NONE|NA|TBD|UNKNOWN|BLDG|APT|UNIT|SUITE|STE)$/.test(m[6] || unit || '') ||
    /\b(?:BLK|BLOCK|OFF|OR|AND|UNDEFINED|NO ADDRESS|PO BOX|MULTIPLE|UNDETERMINED|UNASSIGNED|NOT AVAILABLE|ADDRESS PENDING|NO NAME|NO STREET|NOT KNOWN|NO SITUS|MASKED|INVALID|NO LOCATION|NOT PROVIDED|PENDING|TO BE DETERMINED|UNDEVELOPED|RESTRICTED|NOT DISCLOSED|NOT LISTED|NO RECORD|UNDISCLOSED|UNLISTED)\b/.test(
      upper([line, extra, city].join(' ')),
    ) ||
    /^(?:ADDRESS|UNKNOWN STREET|NO SITE|NA|TBA|MISSING|TO BE ASSIGNED|NO CITY|TEST|NOT APPLICABLE|NONAME)$/.test(
      m[3],
    ) ||
    /^(?:NA|TBA|NO CITY|NO NAME|TEST|NOT APPLICABLE|MISSING)$/.test(upper(city)) ||
    / (?:ST|RD|DR|AVE|CT|LN|WAY|BLVD|PL) [0-9]+ /.test(m[3] + ' ') ||
    !/[A-Z]/.test(m[3]) ||
    /\b(?:N|E|W|S|NW|NE|SW|SE)\b/.test(m[3]) ||
    /\b(?:UNIT|APT|STE|SUITE)\b/.test(m[3]) ||
    !/^([A-Z][A-Z '-]+)$/.test(upper(city)) ||
    /^(?:NOT AVAILABLE|NOT PROVIDED|MASKED|INVALID|UNDETERMINED)$/.test(upper(city)) ||
    placeholder.test(upper([line, extra, city].join(' '))) ||
    !(state === 'FL' ? /^3[2-4]\d{3}$/ : /^(?!00000)\d{5}$/).test(clean(postal)) ||
    (clean(extra) && !unit)
  )
    throw invalidSourceRecord;
  if (m[6] && unit && m[6] !== unit) throw invalidSourceRecord;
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

function principal(readings, consideration) {
  const amounts = [],
    written = []
  for (const t of readings) {
    if (
      /credit (?:line|limit)|line of credit|open.end mortgage|reverse mortgage|maximum (?:amount of (?:principal|indebtedness)|lien|principal)|future advance mortgage|modification of mortgage|assignment of mortgage/i.test(
        t,
      )
    )
      throw invalidSourceRecord;
    const clauses = [
      ...t.matchAll(
        /Note evidences the legal obligation of each Borrower who signed the Note to pay Lender (.{1,360}?)Dollars \(U\.S\.\s*\$\s*([0-9,]+\.\d\d)\b/gi,
      ),
    ]
    if (clauses.length > 1) throw Error('Multiple obligations')
    for (const m of clauses) {
      const spelled = m[1].match(/^([A-Z -]+) AND (NO|\d\d)\/100[ *★.]*$/i)
      if (!spelled) throw Error('Unclear written principal')
      written.push(
        spelled[1].toUpperCase().replace(/[ -]/g, '') +
          (spelled[2].toUpperCase() === 'NO' ? '00' : spelled[2]),
      )
    }
    // Compare every readable dollar amount in the note, including a second engine
    // whose rendering lost the words at a page break.
    for (const m of t.matchAll(/Dollars \(U\.S\.\s*\$\s*([0-9,]+\.\d\d)\b/gi)) {
      if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)\.\d\d$/.test(m[1])) throw Error('Invalid principal number')
      amounts.push(Number(m[1].replaceAll(',', '')))
    }
  }
  const value = unique(amounts, 'principal')
  if (
    !(value > 0 && value < 1e9) ||
    value !== consideration ||
    unique(written, 'written principal') !== words(Math.floor(value)) + value.toFixed(2).slice(-2)
  )
    throw Error('Principal conflicts with written amount or recording')
  return value
}
function collateral(readings) {
  const sites = []
  for (const t of readings) {
    const matches = [
      ...t.matchAll(
        /which (?:currently )?has the address of (.{1,170}?)\s*\(["'*# ]*Property Address/gi,
      ),
    ]
    if (
      matches.length !== 1 ||
      (/\b(?:condominium unit|unit no\.|apartment no\.)/i.test(t) &&
        !/(?:APT |UNIT |#)\w+/i.test(matches[0]?.[1] || ''))
    )
      throw invalidSourceRecord;
    const raw = flat(
      matches[0][1]
        .replace(/[[(]Stre[a-z]{1,3}[!\])][ ]*[[(]Ci[a-z]{2}[\])]/gi, '')
        .replace(/,\s*(?=Florida |FL )/i, ' '),
    )
    const m = raw.match(/^([^,]+), ([A-Z .'-]+) (Florida|FL) (325\d\d)(?:-(\d{4}))?$/i)
    if (!m) throw Error('Invalid collateral')
    const street = upper(m[1]).replace(
      /\b(DRIVE|AVENUE|ROAD|CIRCLE|BOULEVARD|STREET|PLACE|LANE|COURT|TERRACE)\b(?=$| (?:UNIT|APT|#))/g,
      (s) =>
        ({
          DRIVE: 'DR',
          AVENUE: 'AVE',
          ROAD: 'RD',
          CIRCLE: 'CIR',
          BOULEVARD: 'BLVD',
          STREET: 'ST',
          PLACE: 'PL',
          LANE: 'LN',
          COURT: 'CT',
          TERRACE: 'TER',
        })[s],
    )
    const site = {
      ...address(street, '', m[2], m[4]),
      county_name: 'Santa Rosa',
      plus_four_postal_code: m[5] || null,
    }
    for (const u of t.matchAll(
      /\b(?:CONDOMINIUM UNIT|APARTMENT NO\.|UNIT NO\.)\s*#?([A-Z0-9-]+)\b/gi,
    ))
      if (upper(u[1]) !== site.unit_identifier) throw invalidSourceRecord;
    for (const header of t.matchAll(/Property Address:\s*(.{1,120}?\b\d{5}(?:-\d{4})?)\b/gi))
      if (upper(header[1]) !== upper(raw)) throw Error('Conflicting collateral')
    sites.push({ address: site, raw })
  }
  unique(
    sites.map((s) => JSON.stringify(s.address)),
    'property address',
  )
  return sites[0]
}
function parties($, readings) {
  const indexed = $('.detailLabel')
    .filter((_, el) => flat($(el).text()) === 'Mortgagor:')
    .next('.listDocDetails')
    .find('span')
    .map((_, el) => upper($(el).text()))
    .get()
  const compact = (s) => upper(s).replace(/[^A-Z0-9]/g, '')
  const defs = readings
    .map(
      (t) =>
        t.match(
          /\bBorrower["'®*]? is (.{2,320}?) (?:currently residing|with (?:an )?address of|Borrower is the mortgagor)/i,
        )?.[1],
    )
    .filter(Boolean)
  if (!defs.length || !indexed.length) return []
  if (
    indexed.length === 1 &&
    /\b(?:LLC|INC|CORP|LLP|LP)\.?$/.test(indexed[0]) &&
    defs.every((t) => compact(t) === compact(indexed[0]))
  )
    return [{ name: indexed[0], sunbiz_document_number: null }]
  const people = [],
    printed = []
  for (const name of indexed) {
    if (/\b(?:LLC|INC|CORP|TRUST|TRUSTEE|PARTNERSHIP|LP|LLP|BANK|HOLDINGS|PROPERTIES)\b/.test(name))
      return []
    const tokens = name.split(' '),
      last = tokens.shift(),
      first = tokens.shift()
    const suffix = /^(?:JR|SR|II|III|IV)$/.test(tokens.at(-1)) ? tokens.pop() : null
    if (!first || tokens.length > 1 || ![last, first, ...tokens].every((s) => /^[A-Z'-]+$/.test(s)))
      return []
    printed.push([first, ...tokens, last, suffix].filter(Boolean).join(' '))
    const proper = (s) => (s ? s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : null)
    people.push({
      first_name: proper(first),
      last_name: proper(last),
      middle_name: proper(tokens[0]),
      suffix_name: { JR: 'Jr.', SR: 'Sr.' }[suffix] || suffix,
      birth_date: null,
      prefix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    })
  }
  const patterns = [printed.join(' AND '), printed.slice().reverse().join(' AND ')].map(compact)
  if (
    !defs.every((t) =>
      patterns.includes(
        compact(t.replace(/, (?:A |AN |HUSBAND AND WIFE|WIFE AND HUSBAND).*/i, '')),
      ),
    )
  )
    return []
  return people
}
async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  const $ = load(await readCapture('detail'))
  const row = detail($)
  const id = row.request_identifier
  const requests = new Map(input.captures.captures.map((c) => [c.name, c.request]))
  if (
    input.captures.captures.length !== 2 ||
    input.captures.request_identifier !== id ||
    input.captures.sourceUrl !== requests.get('detail')?.url ||
    [...requests.values()].some((r) => Object.keys(r).sort().join() !== 'method,url') ||
    !/^\d+$/.test(id) ||
    requests.get('detail')?.url !== base + 'Details/documentdetails/' + id + '/0/0/0' ||
    requests.get('instrument')?.url !== base + 'Image/DocumentPdfAllPages/' + id ||
    [...requests.values()].some((r) => r.method !== 'GET')
  )
    throw invalidSourceRecord;
  const meta = flat($('body').text())
  const total = Number(meta.match(/Number Of Pages:\s*(\d+)/i)?.[1])
  const consideration = Number(
    meta.match(/Consideration:\s*\$([\d,]+\.\d\d)/)?.[1]?.replaceAll(',', ''),
  )
  const pages = ocr(readCaptureBytes('instrument'), { pages: 4, engines: true })
  if (!pages.length || pages.length !== Math.min(total, 4)) throw Error('Missing mortgage pages')
  const readings = ['vision', 'livetext', 'tesseract']
    .filter((k) => pages.every((p) => p[k]?.trim()))
    .map((k) => flat(pages.map((p) => p[k]).join(' ')))
  if (
    !readings.length ||
    !readings.some(
      (t) =>
        /\bMORTGAGE\b/.test(t) &&
        /TRANSFER OF RIGHTS IN THE PROPERTY/i.test(t) &&
        /Santa Rosa County/i.test(t),
    )
  )
    throw invalidSourceRecord;
  const matches = (re) => readings.flatMap((t) => [...t.matchAll(re)])
  const stamps = matches(/File # (\d+) OR BK (\d+) Pages? (\d+) RECORDED (\d+\/\d+\/\d{2,4})/gi)
  if (
    !stamps.length ||
    stamps.some(
      (m) =>
        m[1] !== row.instrument ||
        m[2] + '/' + m[3] !== row.book_page ||
        iso(m[4].replace(/\/(\d\d)$/, '/20$1')) !== row.recorded,
    )
  )
    throw invalidSourceRecord;
  const amount = principal(readings, consideration)
  const site = collateral(readings)
  const lender = unique(
    matches(/\bLender["'®]? is (.{2,110}?)\.? Lender is (?:a|an) /gi).map((m) => m[1]),
    'lender',
  )
  const note = unique(
    matches(/promissory note dated ([a-z]+ \d{1,2}, \d{4})/gi).map((m) => date(m[1])),
    'note date',
  )
  const end = unique(
    matches(/not (?:[/, ]+)?later than ([a-z]+ \d{1,2}, \d{4})/gi).map((m) => date(m[1])),
    'maturity',
    true,
  )
  if (note > row.recorded || (end && end <= note)) throw invalidSourceRecord;

  const min = unique(
    matches(/\bM *I *N:? *((?:\d[ -]*){17}\d)\b/gi).map((m) => m[1].replace(/[ -]/g, '')),
    'MIN',
    true,
  )
  const ids = []
  for (const reading of readings) {
    const compact = upper(reading).replaceAll(' ', '')
    for (const m of compact.matchAll(
      /(?:A\.?P\.?N\.?|PARCEL(?:ID|NUMBER)?|TAXID)[#：:,、]*(\d{2}-?\d[NS]-?\d\d-?[A-Z0-9]{4}-?[A-Z0-9]{5}-?[A-Z0-9]{4})(?!\d)/g,
    )) {
      ids.push(
        m[1].replaceAll('-', '').replace(/^(..)(..)(..)(....)(.....)(....)$/, '$1-$2-$3-$4-$5-$6'),
      )
    }
  }
  const parcel = unique(ids, 'parcel', true)
  const borrowers = parties($, readings)
  const riders = readings.map((t) => t.match(/check box.{1,370}?Secur.ty Instrument/i)?.[0] || '')
  const checked = (label) =>
    riders.some((t) => new RegExp('(?:^| )\\[?[x×]\\]? ' + label, 'i').test(t))
  // Both OCR engines can render a checked box as an asterisk. Require
  // agreement at the same label in that case. Bullets and blanks are inconclusive.
  const pud =
    checked('Planned Unit Development Rider') ||
    (riders.length >= 2 && riders.every((t) => /\* Planned Unit Development Rider/i.test(t)))
  const section184 =
    checked('Other') && riders.every((t) => /Rider for Section 184 Mortgage/i.test(t))
  const va = checked('V\\.A\\. Rider')
  if (va && section184) throw Error('Contradictory mortgage riders')
  const loan = {
    loan_identifier: '12113:' + row.instrument,
    loan_amount: amount,
    note_amount: amount,
    note_date: note,
    end_date: end,
    recording_date: row.recorded,
    lender_name: lender,
    borrower_count: borrowers.length || null,
    property_address_as_written: site.raw,
    mers_mortgage_identification_number: min,
    planned_unit_development_rider_indicator: pud || null,
    condominium_rider_indicator: checked('Condominium Rider') || null,
    prepayment_penalty_indicator:
      checked('Other') && riders.some((t) => /Prepayment Penalty/i.test(t)) ? true : null,
    interest_rate_type: checked('Adjustable Rate Rider') ? 'Adjustable' : null,
    occupancy: checked('Second Home Rider') ? 'SecondHome' : null,
    mortgage_type: va ? 'Va' : section184 ? 'PublicAndIndianHousing' : null,
    loan_term_months: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    trustee_name: null,
    note_rate_percent: null,
    lien_priority_type: null,
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to + '_' + type })
  for (const [key, req] of requests) {
    const name = 'source_http_request_' + key
    await writeJson(name, req)
    await link('source_http_request_has_source_document', name, input.capture_documents[key])
  }
  async function emit(name, data, detailSource = false) {
    await writeJson(name, data)
    const type = name.replace(/_\d+$/, '') + '_has_source_http_request'
    await link(type, name, 'source_http_request_instrument')
    if (detailSource) await link(type, name, 'source_http_request_detail')
  }
  await emit('loan', loan, true)
  await emit('normalized_address', site.address)
  await link('loan_has_address', 'loan', 'normalized_address')
  const [book, page] = row.book_page.split('/')
  await emit('deed', { deed_type: 'Mortgage', instrument_number: row.instrument, book, page }, true)
  await link('loan_has_deed', 'loan', 'deed')
  if (parcel) {
    await emit('parcel', { parcel_identifier: parcel })
    await link('parcel_has_loan', 'parcel', 'loan')
  }
  for (const [i, party] of borrowers.entries()) {
    const type = party.name ? 'company' : 'person'
    const name = type + '_' + i
    await emit(name, party, true)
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
