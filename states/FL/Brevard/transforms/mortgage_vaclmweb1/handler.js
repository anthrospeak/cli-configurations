import { load } from 'cheerio'
const base = 'https://vaclmweb1.brevardclerk.us/AcclaimWeb/'
function iso(value) {
  const [m, d, y] = value.split('/')
  return [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-')
}
function detail($) {
  $('script,style').remove()
  const t = $('body').text().replace(/\s+/g, ' ')
  const record = t.match(
    /Record Date:\s*(\d+\/\d+\/\d{4})\s+Book Type:\s*OR - Official Records\s+Book \/ Page:\s*(\d+\/\d+)\s+Clerk File Number:\s*(\d+)\b/,
  )
  if (
    !record ||
    !/Doc Type:\s*M - MORTGAGE\s+From Party:/.test(t) ||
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
function principal(readings, consideration) {
  const amounts = [],
    written = []
  for (const t of readings) {
    if (
      /credit (?:line|limit)|line of credit|open.end mortgage|reverse mortgage|maximum principal|future advance mortgage|modification of mortgage/i.test(
        t,
      )
    )
      throw Error('Credit or non-original instrument')
    const clauses = [
      ...t.matchAll(/Note evidences the legal obligation (.{1,800}?)Riders["'®]? means/gi),
    ]
    if (clauses.length > 1) throw Error('Multiple note clauses')
    for (const m of clauses) {
      const numbers = [...m[1].matchAll(/\$\s*([\d, ]+\.\s*\d{2})\b/g)]
      if (numbers.length !== 1) throw Error('Unclear principal')
      const amount = Number(numbers[0][1].replace(/[, ]/g, ''))
      if (!(amount > 0 && amount < 1e9)) throw invalidSourceRecord;
      amounts.push(amount)
      const spelled = m[1].match(/\bLender ([A-Z -]+) AND (NO|\d\d)\/100/i)
      if (spelled)
        written.push(
          spelled[1].toUpperCase().replace(/[ -]/g, '') +
            (spelled[2].toUpperCase() === 'NO' ? '00' : spelled[2]),
        )
    }
  }
  const amount = unique(amounts, 'principal')
  if (
    unique(written, 'written principal') !==
      words(Math.floor(amount)) + amount.toFixed(2).slice(-2) ||
    amount !== consideration
  )
    throw invalidSourceRecord;
  return amount
}
function collateral(readings) {
  const sites = []
  for (const t of readings) {
    const blocks = [
      ...t.matchAll(/which currently has the address of (.{1,170}?)\s*\(["'* ]*Property Address/gi),
    ]
    if (blocks.length > 1) throw Error('Multiple collateral addresses')
    if (!blocks.length) continue
    const raw = flat(
      blocks[0][1]
        .replace(/\s*\[Stree[t!]([\])])/gi, ',')
        .replace(/\[City[\])]/gi, '')
        .replace(/,\s*,/g, ',')
        .replace(/\s*›/g, ',')
        .replace(/,\s*(?=,)/g, ''),
    )
    const m = raw.match(
      /^([1-9]\d*[A-Z]?) (?:(N|E|S|W|NE|NW|SE|SW) )?([A-Z0-9 .'-]+?) ([A-Z]{2,10})(?: (N|E|S|W|NE|NW|SE|SW))?(?: (?:UNIT |APT |# ?)([\w-]+))?, ([A-Z .'-]+?),? Florida (3[234]\d{3})(?:-(\d{4}))?$/i,
    )
    if (
      !m ||
      /\b(?:UNIT|APT|STE|UNKNOWN|VACANT|REDACTED|EXEMPT|NONE|NO ADDRESS|NO SITUS|CONFIDENTIAL|UNAVAILABLE|TBD|UNASSIGNED|NULL|NA)\b/i.test(
        [m[3], m[7], m[6]].join(' '),
      ) ||
      /^[0-9]+$/.test(m[3]) ||
      /^[0-]+$/.test(m[6] || '')
    )
      throw invalidSourceRecord;
    // Ignore a reading with digits embedded in an alphabetic word.
    if (/[a-z]\d/i.test(m[3])) continue
    const suffix = m[4].toUpperCase()
    const abbr =
      {
        DRIVE: 'DR',
        CIRCLE: 'CIR',
        AVENUE: 'AVE',
        STREET: 'ST',
        ROAD: 'RD',
        LANE: 'LN',
        BOULEVARD: 'BLVD',
        COURT: 'CT',
        TERRACE: 'TER',
        PLACE: 'PL',
      }[suffix] || suffix
    const address = {
      street_number: m[1],
      street_pre_directional_text: m[2]?.toUpperCase() || null,
      street_name: m[3].toUpperCase(),
      street_suffix_type: abbr[0] + abbr.slice(1).toLowerCase(),
      street_post_directional_text: m[5]?.toUpperCase() || null,
      unit_identifier: m[6]?.toUpperCase() || null,
      city_name: m[7].toUpperCase(),
      state_code: 'FL',
      country_code: 'US',
      county_name: 'Brevard',
      postal_code: m[8],
      plus_four_postal_code: m[9] || null,
      route_number: null,
    }
    sites.push({ address, raw })
  }
  unique(
    sites.map((s) => JSON.stringify(s.address)),
    'collateral',
  )
  return sites[0]
}
function parties($, readings) {
  const names = $('.detailLabel')
    .filter((_, el) => flat($(el).text()) === 'From Party:')
    .next('.listDocDetails')
    .find('span')
    .map((_, el) => flat($(el).text()))
    .get()
  const clean = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')
  const definitions = readings
    .map(
      (t) =>
        t.match(
          /\bBorrower["'*®]? is (.{2,360}?) (?:currently residing|with (?:an )?address of|Borrower is the mortgagor)/i,
        )?.[1],
    )
    .filter(Boolean)
    .map(clean)
  if (!names.length || !definitions.length) return []
  // Require the whole indexed business name in the definition of Borrower.
  // A lender, MERS, preparer or a party mentioned only in the index is insufficient.
  if (
    names.length === 1 &&
    /\b(?:LLC|INC|CORP|LP|LLP)\.?$/i.test(names[0]) &&
    definitions.every((t) => t === clean(names[0]))
  ) {
    return [{ name: names[0], sunbiz_document_number: null }]
  }
  if (names.some((name) => /\b(?:LLC|INC|CORP|TRUST|LLP|LP|TRUSTEE)\b/i.test(name))) return []
  const result = []
  for (const name of names) {
    const m = name.match(/^([A-Z '-]+),([A-Z'-]+)(?: ([A-Z .'-]+))?$/)
    if (!m || !definitions.every((t) => t.includes(clean(m[2] + (m[3] || '') + m[1])))) return []
    const proper = (s) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
    result.push({
      first_name: proper(m[2]),
      middle_name: m[3] ? proper(m[3]) : null,
      last_name: proper(m[1]),
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    })
  }
  return result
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
        /Brevard County/i.test(t),
    )
  )
    throw invalidSourceRecord;
  const matches = (re) => readings.flatMap((t) => [...t.matchAll(re)])
  const stamps = matches(/CFN (\d+),? OR BK (\d+) Page (\d+),? Recorded (\d+\/\d+\/\d{4})/gi)
  if (
    !stamps.length ||
    stamps.some(
      (m) =>
        m[1] !== row.instrument ||
        m[2] + '/' + m[3] !== row.book_page ||
        iso(m[4]) !== row.recorded,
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
    matches(/not later than ([a-z]+ \d{1,2}, \d{4})/gi).map((m) => date(m[1])),
    'maturity',
    true,
  )
  if (note > row.recorded || (end && end <= note)) throw invalidSourceRecord;
  const min = unique(
    matches(/\bMIN:? (\d{7}-?\d{10}-?\d)(?!\d)/gi).map((m) => m[1].replaceAll('-', '')),
    'MIN',
    true,
  )
  const parcel = unique(
    matches(/\b(?:PIN|A\.?P\.?N\.?)\s*#?: (\d\d-\d\d-\d\d-[A-Z0-9]+(?:-[A-Z0-9.*]+)+)/gi).map(
      (m) => m[1],
    ),
    'parcel',
    true,
  )
  const borrowers = parties($, readings)
  const riders = readings.map((t) => t.match(/check box.{1,370}?Security Instrument/i)?.[0] || '')
  const checked = (label) =>
    riders.some((t) => new RegExp('(?:^| )\\[?[x×]\\]? ' + label, 'i').test(t))
  const loan = {
    loan_identifier: '12009:' + row.instrument,
    loan_amount: amount,
    note_amount: amount,
    note_date: note,
    end_date: end,
    recording_date: row.recorded,
    lender_name: lender,
    borrower_count: borrowers.length || null,
    property_address_as_written: site.raw,
    mers_mortgage_identification_number: min,
    planned_unit_development_rider_indicator: checked('Planned Unit Development Rider') || null,
    condominium_rider_indicator: checked('Condominium Rider') || null,
    prepayment_penalty_indicator:
      checked('Other') && riders.some((t) => /Prepayment Penalty/i.test(t)) ? true : null,
    interest_rate_type: checked('Adjustable Rate Rider') ? 'Adjustable' : null,
    occupancy: checked('Second Home Rider') ? 'SecondHome' : null,
    mortgage_type: checked('V\\.A\\. Rider') ? 'Va' : null,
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
