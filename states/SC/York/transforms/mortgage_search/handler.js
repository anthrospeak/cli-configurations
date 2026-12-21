const norm = (s) =>
  String(s ?? '')
    .trim()
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
const suffix = {
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  DR: 'Dr',
  DRIVE: 'Dr',
  RD: 'Rd',
  ROAD: 'Rd',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  CT: 'Ct',
  COURT: 'Ct',
  LN: 'Ln',
  LANE: 'Ln',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  ST: 'St',
  STREET: 'St',
  TRL: 'Trl',
  TRAIL: 'Trl',
  PL: 'Pl',
  PLACE: 'Pl',
  BLVD: 'Blvd',
  BOULEVARD: 'Blvd',
  WAY: 'Way',
  TER: 'Ter',
  RUN: 'Run',
  LOOP: 'Loop',
  XING: 'Xing',
}
function siteAddress(raw) {
  const line = norm(raw)
  const unit = line.match(/,? (?:APT|UNIT|STE|SUITE|#) *([A-Z0-9-]+)$/)
  const parts = (unit ? line.slice(0, unit.index) : line).split(' ')
  const street_number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const street_post_directional_text = dir(parts.at(-1))
  if (street_post_directional_text) parts.pop()
  const street_suffix_type = suffix[parts.pop()]
  const street_pre_directional_text = parts.length > 1 ? dir(parts[0]) : null
  if (street_pre_directional_text) parts.shift()
  const street_name = parts.join(' ')
  if (
    parts
      .slice(0, -1)
      .some((word, i) => suffix[word] && /^\d/.test(parts[i + 1]))
  )
    throw Error('Multiple numbered streets')
  if (
    !/^[1-9]\d{0,6}[A-Z]?$/.test(street_number) ||
    !street_suffix_type ||
    !/^[A-Z0-9'-]+(?: [A-Z0-9'-]+)*$/.test(street_name) ||
    !/[A-Z]/.test(street_name) ||
    /\b(?:UNKNOWN|UNK|NONE|NULL|VACANT|NOT AVAILABLE|UNDETERMINED|TBA|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NOT ASSIGNED|NO ADDRESS|LOT|TRACT|BOX|UNIT|APT|MULTIPLE)\b/.test(
      street_name,
    ) ||
    /^(?:UNKNOWN|NONE|NULL|TBD)$/.test(unit?.[1])
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'SC',
    county_name: 'York',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number,
    street_name,
    street_pre_directional_text,
    street_post_directional_text,
    street_suffix_type,
    unit_identifier: unit?.[1] || null,
    route_number: null,
  }
}
function writtenAmount(text) {
  const small =
    'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
      ' ',
    )
  const tens =
    'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
  let total = 0,
    part = 0
  for (const word of text.toLowerCase().split(/[ -]+/)) {
    if (small.includes(word)) part += small.indexOf(word)
    else if (tens.includes(word)) part += 10 * tens.indexOf(word)
    else if (word === 'hundred') part *= 100
    else if (word === 'million' || word === 'thousand') {
      total += part * (word === 'million' ? 1000000 : 1000)
      part = 0
    } else if (word !== 'and') throw Error('Unrecognized principal wording')
  }
  return total + part
}
function only(text, re, label) {
  const hits = [...text.matchAll(re)]
  if (hits.length !== 1) throw Error('Missing or conflicting ' + label)
  return hits[0]
}
function calendar(raw) {
  const months =
    'january february march april may june july august september october november december'.split(
      ' ',
    )
  const [name, d, y] = raw.toLowerCase().replace(',', '').split(' ')
  const result =
    y +
    '-' +
    String(months.indexOf(name) + 1).padStart(2, '0') +
    '-' +
    d.padStart(2, '0')
  if (
    !Number.isFinite(Date.parse(result)) ||
    new Date(result).toISOString().slice(0, 10) !== result
  )
    throw invalidSourceRecord;
  return result
}
function recording(c, pages) {
  const { request, name } = c
  const q = request.multiValueQueryString
  const path = q?.file?.[0]?.match(
    /^(\d{4})\/(\d\d)(\d\d)\/(\d{10}|\d{12})\.tif$/,
  )
  if (
    !path ||
    request.url !== 'https://search.yorkdeeds.com/view_image.php' ||
    request.method !== 'GET' ||
    q.file.length !== 1 ||
    q.type.join() !== 'pdf' ||
    !path[4].startsWith(path[1])
  )
    throw Error('Invalid York PDF reference')
  const [, yyyy, mm, dd, instrument_number] = path
  const stamp = pages[0]
  const stampID = stamp?.match(
    /YORK COUNTY, SC (?:[A-Za-z]+ \d+ )?(\d{10,12})\b/,
  )
  if (stampID && stampID[1] !== instrument_number)
    throw Error('Conflicting York instrument number')
  if (!stamp?.includes('RECORDING FEES') || !stamp.includes('DEFINITIONS'))
    throw Error('Unsupported York mortgage form')
  if (
    !stamp ||
    !stamp.includes('YORK COUNTY, SC') ||
    !stamp.includes('MORTGAGE') ||
    !stamp.includes(mm + '-' + dd + '-' + yyyy) ||
    !new RegExp('\\b' + instrument_number + '\\b').test(stamp)
  )
    throw invalidSourceRecord;
  const [, book, page, last] = only(
    stamp,
    /BK:\s*RB\s*(\d+)\s*PG:\s*(\d+)\s*-\s*(\d+)/gi,
    'York stamp',
  )
  if (
    name !== 'mortgage-b' + book + '-p' + page ||
    pages.length !== Math.min(4, +last - Number(page) + 1)
  )
    throw Error('Wrong book, page or incomplete scan')
  for (const [i, line] of pages.entries()) {
    if (!line.endsWith('Book ' + book + ' Page ' + (+page + i)))
      throw Error('Unverified scan page ' + (i + 1))
  }
  return {
    recording_date: yyyy + '-' + mm + '-' + dd,
    deed: { book, page, instrument_number, deed_type: 'Mortgage' },
  }
}
function note(text) {
  if (
    /line of credit|credit limit|maximum lien|revolving credit|open.end mortgage/i.test(
      text,
    )
  )
    throw Error('Cannot treat a credit ceiling as principal')
  const dated = only(
    text,
    /promissory note (?:signed by Borrower and )?dated ([a-z]+ \d{1,2}, \d{4})/gi,
    'note date',
  )
  const note_date = calendar(dated[1])
  const end_date = calendar(
    only(
      text,
      /in full not later than ([a-z]+ \d{1,2}, \d{4})/gi,
      'maturity date',
    )[1],
  )
  // The numeric amount must belong to the payment promise and agree with the written sum.
  const sum = only(
    text,
    /(?:owes Lender|to pay Lender) ([A-Z -]{3,170}?) AND (?:NO|00)[^$]{0,130}?Dollars [({]U\.S[.,] \$\s*((?:\d{1,3}(?:,\d{3})+|\d+)\.00)\s*[)j]?\s*plus interest/gi,
    'principal',
  )
  const principal = Number(sum[2].replace(/,/g, ''))
  if (
    sum.index < dated.index ||
    !Number.isSafeInteger(principal) ||
    principal <= 0 ||
    writtenAmount(sum[1]) !== principal ||
    end_date <= note_date
  )
    throw Error('Conflicting note principal or dates')
  for (const m of text.matchAll(
    /(?:principal (?:amount|sum)(?: of)?|Dollars\s*[({]U\.S[.,])\s*\$\s*([\d,.]+)/gi,
  )) {
    if (Number(m[1].replace(/,/g, '')) !== principal)
      throw Error('Conflicting principal amounts')
  }
  return { note_date, end_date, note_amount: principal, loan_amount: principal }
}
function collateral(text) {
  const raw = only(
    text,
    /which currently has the address of (.{5,180}?)\s*\(["“]Property Address/gi,
    'mortgaged property address',
  )[1]
  const line = raw
    .replace(/\[(?:Street|City)[\]}]/gi, '')
    .replace(/- (\d{4})$/, '-$1')
    .replace(/\s+/g, ' ')
    .replace(/ ,/g, ',')
    .trim()
  // Resolve the street/city boundary by the street suffix, never by a party address.
  const split = line.match(
    /^(.+?\b(?:Rd|Road|St|Street|Ct|Court|Ave|Avenue|Dr|Drive|Ln|Lane|Pkwy|Parkway|Cir|Circle|Blvd|Way|Pl|Place|Trl)\.?\b(?: [NSEW])?(?:,? (?:Unit|Apt|#) *[A-Z0-9-]+)?)\.?,? ([a-z '-]+?),? (?:South Carolina|SC) (\d{5})(?:-(\d{4}))?$/i,
  )
  if (
    !split ||
    /^(?:UNKNOWN|NONE|NULL|TBD|UNASSIGNED)$/i.test(split[2]) ||
    !/^29\d{3}$/.test(split[3])
  )
    throw Error('Unresolved collateral city or ZIP')
  if ((text.match(/which currently has the address of/gi) || []).length !== 1)
    throw invalidSourceRecord;
  const address = siteAddress(split[1])
  address.city_name = norm(split[2])
  address.postal_code = split[3]
  address.plus_four_postal_code = split[4] || null
  const units = [...text.matchAll(/designated as Unit #?([A-Z0-9-]+)\b/gi)].map(
    (x) => x[1],
  )
  if (address.unit_identifier) units.push(address.unit_identifier)
  if (new Set(units).size > 1) throw Error('Conflicting collateral units')
  if (units.length) address.unit_identifier = units[0]
  const ids = new Set(
    [
      ...text.matchAll(
        /\b(?:A\.?P\.?N\.?|PIN|Tax Map (?:Number|ID)|Parcel \[?ID Number|TMS)\s*[#:]*(?:\s*)(\d{3}[- ]?\d\d[- ]?\d\d[-+]? ?\d{3})\b/gi,
      ),
    ].map((m) => m[1].replace(/\D/g, '')),
  )
  if (ids.size > 1 || ids.has('0000000000'))
    throw Error('Conflicting parcel identifiers')
  return { address, line, parcel: [...ids][0] }
}
function parties(text) {
  const lender = only(
    text,
    /["“]Lender["”]\s*is (.{2,120}?)\.?(?: |(?<=\.))Lender\s*is/gi,
    'lender definition',
  )[1]
  const borrower = only(
    text,
    /["“][BS]orrower["”]\s*is (.{2,200}?)(?=, (?:a married couple|husband and wife|single woman|an unmarried (?:man|woman)|currently residing)| currently residing| Borrower is the mortgagor)/gi,
    'borrower definition',
  )[1]
  if (
    !/Borrower is the mortgagor/i.test(text) ||
    /^(?:UNKNOWN|NONE|NULL|TBD)$/i.test(lender) ||
    norm(lender) === norm(borrower)
  )
    throw Error('Unverified mortgagor')
  if (
    /\b(?:LLC|INC|CORP|LTD)\.?$/i.test(borrower) &&
    /^[A-Z0-9][A-Z0-9 .'-]*,? (?:LLC|INC|CORP|LTD)\.?$/i.test(borrower) &&
    !/\b(?:and|trustee|nominee|lender|agent|MERS|successors|assigns)\b/i.test(
      borrower,
    ) &&
    norm(borrower) !== norm(lender)
  )
    return {
      lender,
      people: [
        {
          type: 'company',
          data: { name: borrower, sunbiz_document_number: null },
        },
      ],
    }
  if (
    /\b(?:LLC|INC|CORP|LTD|TRUST|TRUSTEE|MERS|NOMINEE|AGENT|COMPANY|LENDER)\b/i.test(
      borrower,
    )
  )
    throw Error('Ambiguous corporate borrower')
  const title = (s) => s[0].toUpperCase() + s.slice(1).toLowerCase()
  const names = borrower.split(/ and /i)
  if (new Set(names.map(norm)).size !== names.length)
    throw Error('Duplicate borrower')
  const people = names.map((s) => {
    if (
      !/^[a-z]+(?: [a-z]+){1,2}$/i.test(s) ||
      /\b(?:LLC|INC|CORP|LTD|TRUST|TRUSTEE|BANK|COMPANY|ESTATE|PARTNERSHIP|JR|SR|III)\b/i.test(
        s,
      )
    )
      throw Error('Unresolved borrower name')
    const p = s.split(' ').map(title)
    return {
      type: 'person',
      data: {
        first_name: p[0],
        middle_name: p.length === 3 ? p[1] : null,
        last_name: p.at(-1),
        suffix_name: null,
        birth_date: null,
        prefix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    }
  })
  return { lender, people }
}
function minNumber(text) {
  const matches = [...text.matchAll(/\bM[IT]N:?\s*([\d -]{18,23})\b/g)]
  if (new Set(matches.map((m) => m[1].replace(/\D/g, ''))).size > 1)
    throw Error('Conflicting MERS IDs')
  const m = matches[0]
  if (!m || !/MERS (?:PHONE|is)/i.test(text)) return null
  const digits = m[1].replace(/\D/g, '')
  const sum = [...digits].reverse().reduce((n, c, i) => {
    const d = +c * (1 + (i % 2))
    return n + (d > 9 ? d - 9 : d)
  }, 0)
  return digits.length === 18 && sum % 10 === 0 ? digits : null
}
async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures

  const link = (type, from, to) =>
    writeRelationship({
      type,
      name: 'rel_' + from + '_' + to.replace(/-/g, '_'),
      from,
      to,
    })
  for (const { name, request } of captures) {
    const key = 'source_http_request_' + name.replace(/-/g, '_')
    await writeJson(key, request)
    await link(
      'source_http_request_has_source_document',
      key,
      input.capture_documents[name],
    )
  }
  async function emit(type, key, value, source) {
    await writeJson(key, value)
    await link(
      type + '_has_source_http_request',
      key,
      'source_http_request_' + source.replace(/-/g, '_'),
    )
  }
  if (captures.length !== 1 || captures[0].type !== 'pdf')
    throw invalidSourceRecord;
  const c = captures[0],
    source = c.name
  const bytes = await readCaptureBytes(source)
  if (bytes.subarray(0, 5).toString() !== '%PDF-')
    throw Error('Missing original PDF')
  const pages = ocr(bytes, { pages: 4 }).map((page) =>
    page.replace(/\s+/g, ' ').trim(),
  )
  const { deed, recording_date } = recording(c, pages)
  const text = pages.join(' ')
  const terms = note(text)
  if (terms.note_date > recording_date)
    throw Error('Note dated after recording')
  const { address, line, parcel } = collateral(text)
  const { lender, people } = parties(text)
  const rider = (label) =>
    new RegExp('\\[X\\] ' + label + ' Rider', 'i').test(text)
      ? true
      : new RegExp('\\[[_ ]?\\] ' + label + ' Rider', 'i').test(text)
        ? false
        : null
  await emit(
    'loan',
    'loan',
    {
      loan_identifier: '45091:' + deed.instrument_number,
      recording_date,
      ...terms,
      lender_name: lender,
      borrower_count: people.length,
      property_address_as_written: line,
      mers_mortgage_identification_number: minNumber(text),
      mortgage_type: /Modified for FHA\b/i.test(text)
        ? 'Fha'
        : /Modified for VA\b/i.test(text)
          ? 'Va'
          : null,
      occupancy:
        /Occupancy\. Borrower shall occupy, establish, and use the Property as Borrower.s principal residence/i.test(
          text,
        )
          ? 'PrimaryResidence'
          : null,
      planned_unit_development_rider_indicator: rider(
        'Planned Unit Development',
      ),
      condominium_rider_indicator: rider('Condominium'),
      interest_rate_type: rider('Adjustable Rate') ? 'Adjustable' : null,
      note_rate_percent: null,
      lien_priority_type: null,
      loan_closing_date: null,
      loan_purpose_type: null,
      prepayment_penalty_indicator: null,
      loan_term_months: null,
      trustee_name: null,
    },
    source,
  )
  await emit('deed', 'deed', deed, source)
  await link('loan_has_deed', 'loan', 'deed')
  await emit('normalized_address', 'normalized_address', address, source)
  await link('loan_has_address', 'loan', 'normalized_address')
  if (parcel) {
    await emit('parcel', 'parcel', { parcel_identifier: parcel }, source)
    await link('parcel_has_loan', 'parcel', 'loan')
  }
  for (const [i, { type, data }] of people.entries()) {
    const key = type + '_borrower_' + i
    await emit(type, key, data, source)
    await link(type + '_has_loan', key, 'loan')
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
