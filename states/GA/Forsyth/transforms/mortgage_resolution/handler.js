const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => text(v).toUpperCase()
const streetKey = (v) =>
  upper(v)
    .replace(/\./g, '')
    .replace(
      /\b(ROAD|LANE|DRIVE|WY|TRAIL|COURT|STREET|AVENUE|TRACE)$/,
      (x) =>
        ({
          ROAD: 'RD',
          LANE: 'LN',
          DRIVE: 'DR',
          WY: 'WAY',
          TRAIL: 'TRL',
          COURT: 'CT',
          STREET: 'ST',
          AVENUE: 'AVE',
          TRACE: 'TRCE',
        })[x],
    )

function address(line) {
  const parts = streetKey(line).split(' ')
  const number = parts.shift()
  const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const suffix =
    'St Ave Blvd Cir Ct Dr Ln Pkwy Pl Rd Ter Trl Way Aly Hwy Sq Loop Path Pass Row Walk Cmn Cv Expy Trce Grv Vw Pt Run Vis Cres Plz Fwy Xing Rdg Gln Mtn'
      .split(' ')
      .find((v) => upper(v) === parts.at(-1))
  if (suffix) parts.pop()
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !parts.length ||
    /\b(UNIT|STE|APT|SUITE)\b|#/.test(upper(line)) ||
    !/^[A-Z0-9 '-]*[A-Z][A-Z0-9 '-]*$/.test(parts.join(' ')) ||
    /\b(UNKNOWN|UNASSIGNED|TBD|UNNAMED|NOT ASSIGNED|NO ADDRESS|NULL|NONE|VACANT|UNAVAILABLE|UNDETERMINED|MULTIPLE|LOT|TRACT|PO BOX)\b/.test(
      upper(line),
    )
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix ?? null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: null,
    route_number: null,
    city_name: null,
    state_code: 'GA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Forsyth',
  }
}

function person(first, last, middle = null) {
  const title = (s) =>
    upper(s)
      .toLowerCase()
      .replace(/(^|[ '-])([a-z])/g, (v) => v.toUpperCase())
  return {
    first_name: title(first),
    last_name: title(last),
    middle_name: middle ? title(middle) : null,
    birth_date: null,
    suffix_name: null,
    prefix_name: null,
    us_citizenship_status: null,
    veteran_status: null,
  }
}
function date(raw) {
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  const month = parts
    ? +parts[1]
    : 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ').indexOf(upper(raw).slice(0, 3)) + 1
  const day = parts ? +parts[2] : Number(raw.match(/\d+/)[0])
  const iso = raw.slice(-4) + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0')
  if (!Number.isFinite(Date.parse(iso)) || !new Date(iso).toISOString().startsWith(iso))
    throw invalidSourceRecord;
  return iso
}

function unique(values, label) {
  const items = [...new Set(values)]
  if (items.length !== 1) throw Error('Missing or conflicting ' + label)
  return items[0]
}
function digits(raw) {
  if (!/^([0-9]{1,3}(?:[.,;]\d{3})+|\d+)[.:]\d{2}$/.test(raw)) throw Error('Unclear dollar amount')
  return Number(raw.replace(/\D/g, ''))
}
function spelled(raw) {
  const small =
    'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split(
      ' ',
    )
  const tens = 'ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ')
  let amount = 0,
    part = 0
  for (const word of upper(raw).split(/[- ]+/)) {
    if (small.includes(word)) part += small.indexOf(word)
    else if (tens.includes(word)) part += tens.indexOf(word) * 10
    else if (word === 'HUNDRED') part *= 100
    else if (word === 'THOUSAND' || word === 'MILLION') {
      amount += part * (word === 'THOUSAND' ? 1000 : 1000000)
      part = 0
    } else if (word !== 'AND') throw Error('Unclear written principal')
  }
  return amount + part
}
function principal(readings) {
  const amounts = []
  let words = 0
  for (const t of readings) {
    if (
      /\b(?:HOME EQUITY LINE|CREDIT LIMIT|LINE OF CREDIT|REVOLVING CREDIT|OPEN.END CREDIT|MODIFICATION AGREEMENT)\b/i.test(
        t,
      )
    )
      throw Error('Not an unambiguous closed-end security deed')
    for (const m of t.matchAll(
      /\b(?:ORIGINAL LOAN AMOUNT|ORIGINAL PRINCIPAL AMOUNT)\s*:?\s*\$\s*([0-9.,;:]+)/gi,
    ))
      amounts.push(digits(m[1]))
    for (const m of t.matchAll(/\b(?:Dollars\s*)?\(U\.S\.\s*\$\s*([0-9.,;:]+)/gi))
      amounts.push(digits(m[1]))
    for (const m of t.matchAll(/(?:owes|pay) Lender ["'*]*([A-Z -]+?) AND (NO|\d\d)\/100/gi)) {
      words++
      amounts.push(spelled(m[1]) * 100 + (upper(m[2]) === 'NO' ? 0 : +m[2]))
    }
  }
  const value = unique(amounts, 'principal')
  if (!words || !(value > 0) || !readings.some((t) => /Dollars \(U\.S\.\s*\$\s*[0-9]/i.test(t)))
    throw Error('Missing note principal in words or figures')
  return value / 100
}
function situs(readings) {
  const found = []
  for (const t of readings) {
    for (const m of t.matchAll(
      /\bthe address of (.{1,115}?)\b(Georgia|Geergia)[, ]+(\d{5}(?:-\d{4})?)\b/gi,
    )) {
      // Printed street/city labels may follow the fields or come between them.
      const parts =
        /^(\d+ [A-Za-z0-9 '-]+?)(?:, | \[Street\] )([A-Za-z '-]+?)(?:,? (?:[[(][a-z]+\] ?)+)?\s*,?\s*$/i.exec(
          m[1],
        )
      if (
        !parts ||
        /\b(?:UNKNOWN|UNASSIGNED|NONE|NULL|TBD|UNINCORPORATED|UNIT|APT|SUITE|STE)\b/i.test(parts[2]) ||
        /^00000/.test(m[3])
      )
        throw invalidSourceRecord;
      const [zip, plus] = m[3].split('-')
      const site = {
        ...address(parts[1]),
        city_name: upper(parts[2]),
        postal_code: zip,
        plus_four_postal_code: plus || null,
      }
      if (!site.street_suffix_type) throw invalidSourceRecord;
      found.push({
        site,
        labeled: /\[S[a-z]+\] \[C[a-z]+\]/i.test(m[1]),
        literal: parts[1] + ', ' + parts[2] + ', Georgia ' + m[3],
      })
    }
  }
  // A merged [Street][City] caption can look like an extra word after
  // the city. Resolve it only when another engine separates both labels
  // and all other address components agree.
  const labeled = found.filter((x) => x.labeled)
  if (labeled.length) {
    for (const row of found) {
      const city = labeled[0].site.city_name
      if (
        !row.labeled &&
        row.site.city_name.startsWith(city + ' ') &&
        /^I?S[A-Z]{4,12}L$/.test(row.site.city_name.slice(city.length + 1))
      ) {
        row.site.city_name = city
        row.literal = labeled[0].literal
      }
    }
  }
  unique(
    found.map((x) => JSON.stringify(x.site)),
    'collateral address',
  )
  return found[0]
}
function parties(t) {
  const borrowers = [
    ...t.matchAll(
      /\([AB]\) ["'*]?Borrower["'*]?\s*is ([A-Z' -]{3,80}?)(?:\. Borrower is the grantor|, (?:A )?(?:SINGLE ?(?:MAN|WOMAN|PERSON)|UNMARRIED (?:MAN|WOMAN))\b(?: currently residing at [^.]{1,100})?\.? Borrower is the grantor)/gi,
    ),
  ]
  const name = unique(
    borrowers.map((m) => upper(m[1])),
    'individual borrower',
  )
  const names = name.split(' ')
  if (
    names.length < 2 ||
    names.length > 3 ||
    /\b(LLC|INC|AND|OR|TRUST|ET AL|JR|SR|CORP|COMPANY|TRUSTEE)\b/.test(name)
  )
    throw Error('Ambiguous grantor')
  return person(names[0], names.at(-1), names[2] ? names[1] : null)
}
function minNumber(readings) {
  const numbers = new Set()
  for (const t of readings) {
    for (const m of t.matchAll(/\bMIN[: ]+([0-9-]{18,20})\b/gi)) {
      const min = m[1].replace(/-/g, '')
      const check = [...min].reverse().reduce((sum, n, i) => {
        const v = Number(n) * (i % 2 ? 2 : 1)
        return sum + (v > 9 ? v - 9 : v)
      }, 0)
      if (min.length === 18 && check % 10 === 0) numbers.add(min)
    }
  }
  if (numbers.size > 1) throw Error('Conflicting MINs')
  return [...numbers][0] || null
}
async function mapPreparedRecord({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const docs = input.captures.captures
  if (docs.length !== 1) throw Error('Expected one recorded security deed')
  const { name, request } = docs[0]
  const ref = /^sd-(\d+)-(\d+)-(\d+)-(\d{8})$/.exec(name)
  if (
    !ref ||
    +ref[3] < 1 ||
    request.url !==
      'https://resolution.forsythco.com/External/HTML5Viewer/wscottfilexfer.asmx/RetrieveCachedPDF'
  )
    throw Error('Missing public instrument')
  const [, book, page, count, day] = ref
  const pages = ocr(readCaptureBytes(name), { engines: true, pages: Math.min(4, +count) })
  if (
    pages.length !== Math.min(4, +count) ||
    pages.some((p) => !text(p.vision || p.tesseract || p.livetext))
  )
    throw Error('Missing in-scope page')
  const readings = [text(pages.map((p) => p.vision || p.tesseract || p.livetext).join(' '))]
  if (pages.every((p) => p.livetext)) readings.push(text(pages.map((p) => p.livetext).join(' ')))
  const fronts = Object.values(pages[0]).map(text)
  const stamps = fronts.flatMap((t) => [...t.matchAll(/\bBK\s*(\d+)\s*P[GA]\s*(\d+)\s*-\s*(\d+)/gi)])
  if (
    !stamps.length ||
    stamps.some((m) => m[1] !== book || m[2] !== page || +m[3] - Number(page) + 1 !== Number(count)) ||
    !fronts.some((t) => /Forsyth County,? GA/i.test(t))
  )
    throw invalidSourceRecord;
  const recording_date = unique(
    fronts.flatMap((t) =>
      [...t.matchAll(/\bRecorded:\s*(?:\$[0-9.,]+ )?(\d{1,2}\/\d{1,2}\/\d{4})\b/gi)].map((m) =>
        date(m[1]),
      ),
    ),
    'recording date',
  )
  const t = readings[0]
  if (
    recording_date.replace(/-/g, '') !== day ||
    !(/\bSECURITY DEED\b/i.test(t) && /\bpromissory note\b/i.test(t)) ||
    /\b(?:TRACT|PARCEL) (?:TWO|2)\b/i.test(t)
  )
    throw invalidSourceRecord;
  const dates = (re) => readings.flatMap((t) => [...t.matchAll(re)].map((m) => date(m[1])))
  const note_date = unique(
    dates(/promissory note (?:signed by Borrower and )?dated\.? ([a-z]+ \d{1,2}[.,] ?\d{4})/gi),
    'note date',
  )
  const end_date = unique(
    dates(/(?:in full not later than|MATURITY DATE FOR SUCH DEBT:) ([a-z]+ \d{1,2}[.,] ?\d{4})/gi),
    'maturity',
  )
  if (note_date > recording_date || end_date <= note_date) throw Error('Invalid dates')
  const amount = principal(readings)
  const { site, literal } = situs(readings)
  const parcel = unique(
    readings.flatMap((t) =>
      [
        ...t.matchAll(
          /\b(?:APN|TAX ID|MAP PARCEL|PARCEL ID(?: NUMBER)?)\s*[:# ]+\s*(\d{3}[ -]?(?:000[ -]?)?\d{3})\b/gi,
        ),
      ].map((m) => m[1].replace(/[- ]/g, '')),
    ),
    'parcel',
  )
  const lenderReadings = readings.flatMap((t) =>
    [...t.matchAll(/\bLender["'”]{1,2}\s*is (.{2,120}?)\.? Lender\s*is\s*a/gi)].map((m) => upper(m[1])),
  )
  const lender_name = unique(
    lenderReadings.map((value) => {
      const candidate = value.replace(/\bDUA\b/, 'DBA')
      return lenderReadings.includes(candidate) ? candidate : value
    }),
    'lender',
  )
  const borrower = parties(t)
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[name],
  )
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, 'source_http_request')
  }
  await emit('normalized_address', site)
  await emit('parcel', { parcel_identifier: parcel })
  await emit('deed', { book, page, deed_type: 'Security Deed' })
  await emit('person', borrower)
  await emit('loan', {
    loan_identifier: '13117:' + book + '/' + page,
    loan_amount: amount,
    note_amount: amount,
    note_date,
    recording_date,
    end_date,
    lender_name,
    borrower_count: 1,
    property_address_as_written: literal,
    mers_mortgage_identification_number: minNumber(readings),
    planned_unit_development_rider_indicator: /\bXX Planned Unit Development Rider/i.test(t)
      ? true
      : null,
    condominium_rider_indicator: /\bXX Condominium Rider/i.test(t) ? true : null,
    loan_closing_date: null,
    interest_rate_type: null,
    lien_priority_type: null,
    loan_purpose_type: null,
    loan_term_months: null,
    mortgage_type: null,
    note_rate_percent: null,
    prepayment_penalty_indicator: null,
    trustee_name: null,
    occupancy: null,
  })
  await link('loan_has_address', 'loan', 'normalized_address')
  await link('loan_has_deed', 'loan', 'deed')
  await link('parcel_has_loan', 'parcel', 'loan')
  await link('person_has_loan', 'person', 'loan')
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
