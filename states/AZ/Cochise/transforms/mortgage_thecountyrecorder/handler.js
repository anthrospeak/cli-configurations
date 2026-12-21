// OCR parser adapted from the public cli-configurations Pima mortgage workflow at 406be7e.
var MONTHS = [
  'JANUARY',
  'FEBRUARY',
  'MARCH',
  'APRIL',
  'MAY',
  'JUNE',
  'JULY',
  'AUGUST',
  'SEPTEMBER',
  'OCTOBER',
  'NOVEMBER',
  'DECEMBER',
]
function luhn(digits) {
  let total = 0
  ;[...digits].reverse().forEach((c, k) => {
    let d = Number(c)
    if (k % 2) {
      d *= 2
      if (d > 9) d -= 9
    }
    total += d
  })
  return total % 10 === 0
}
function parseDate(s) {
  const m = /^([A-Za-z]{3,10})\.?\s*(\d{1,2})\s*[,.]?\s*(\d{4})/.exec(s.trim())
  if (!m) return null
  const word = m[1].toUpperCase()
  const month = MONTHS.findIndex((m) => word === m || word === m.slice(0, 3))
  const [day, year] = [Number(m[2]), Number(m[3])]
  if (month < 0 || day < 1 || day > 31 || year < 1900 || year > 2100) return null
  const date = new Date(Date.UTC(year, month, day))
  return date.getUTCDate() === day ? date.toISOString().slice(0, 10) : null
}
function creditFacility(text) {
  return /\b(?:HELOC|line of credit|credit (?:line|limit)|revolving (?:credit|line)|open end (?:line|credit)|maximum (?:principal|credit|indebtedness)|reverse mortgage)\b/i.test(
    text.replace(/[\s‐‑–—-]+/g, ' '),
  )
}

var CHECKED = /^[[(|]?[xX×☒☑✓✔Ⓧ*][\])|IlJ1]?$/
function riderMark(window, name) {
  const words = name
    .replace(/\./g, String.raw`\.?`)
    .split(' ')
    .join(String.raw`\s*`)
  const m = new RegExp(String.raw`(\[\s*[^\]\s]?\s*\]|\S{0,4})\s*` + words, 'i').exec(window)
  if (!m) return null
  const mark = m[1]
  if (CHECKED.test(mark)) return true
  if (/^(?:☐|□|\[\s*\])$/.test(mark)) return false
  if (mark === '' || /^(?:ider|der|er|r|s)$/i.test(mark)) return 'absent'
  return null
}
function riderTicked(flat, name) {
  const list2 =
    /"?Riders"?\s*means/i.exec(flat) ??
    /following Riders are to be|check box(?:es)? as applicable/i.exec(flat)
  if (!list2) return null
  const window = flat.slice(list2.index, list2.index + 900)
  const mark = riderMark(window, name)
  return mark === 'absent' ? null : mark
}
var SMALL = {
  ZERO: 0,
  ONE: 1,
  TWO: 2,
  THREE: 3,
  FOUR: 4,
  FIVE: 5,
  SIX: 6,
  SEVEN: 7,
  EIGHT: 8,
  NINE: 9,
  TEN: 10,
  ELEVEN: 11,
  TWELVE: 12,
  THIRTEEN: 13,
  FOURTEEN: 14,
  FIFTEEN: 15,
  SIXTEEN: 16,
  SEVENTEEN: 17,
  EIGHTEEN: 18,
  NINETEEN: 19,
  TWENTY: 20,
  THIRTY: 30,
  FORTY: 40,
  FIFTY: 50,
  SIXTY: 60,
  SEVENTY: 70,
  EIGHTY: 80,
  NINETY: 90,
}
var SCALE = {
  THOUSAND: 1e3,
  MILLION: 1e6,
  BILLION: 1e9,
}
var WORDS = [...Object.keys(SMALL), 'HUNDRED', ...Object.keys(SCALE)]
function numberWord(token) {
  const t = token.toUpperCase().replace(/[^A-Z]/g, '')
  if (t.length < 3) return t === 'AND' ? 'AND' : null
  if (t === 'AND') return 'AND'
  if (WORDS.includes(t)) return t
  return null
}
function amountInWords(text) {
  const flat = text.replace(/\s+/g, ' ')
  for (const m of flat.matchAll(/Dollars/gi)) {
    if (/^\s*AND\s+(?:\d{2}|NO)\s+CENTS/i.test(flat.slice(m.index + 7, m.index + 30))) continue
    const before = flat.slice(Math.max(0, m.index - 260), m.index)
    const cents =
      /(\d{2}|NO)\s*\/\s*100(?:THS)?[\s*.-]*$/i.exec(before) ??
      /DOLLARS\s+AND\s+(\d{2}|NO)\s+CENTS[\s*.-]*$/i.exec(before)
    const head = cents ? before.slice(0, cents.index) : before
    const tokens = head
      .replace(/[*_.,]/g, ' ')
      .replace(/&/g, ' AND ')
      .split(/[\s-]+/)
      .filter(Boolean)
    const run = []
    for (let i = tokens.length - 1; i >= 0; i--) {
      const w = numberWord(tokens[i])
      if (!w) break
      run.unshift(w)
    }
    while (run[0] === 'AND') run.shift()
    if (!run.some((w) => w !== 'AND')) continue
    let total = 0
    let current = 0
    for (const w of run) {
      if (w === 'AND') continue
      if (w in SMALL) current += SMALL[w]
      else if (w === 'HUNDRED') current = (current || 1) * 100
      else {
        total += (current || 1) * SCALE[w]
        current = 0
      }
    }
    const value = total + current + (cents && /\d/.test(cents[1]) ? Number(cents[1]) / 100 : 0)
    if (value >= 1e3) return value
  }
  return null
}
function principal(texts) {
  const amounts = new Set()
  let signed = false
  for (const text of texts) {
    if (creditFacility(text) || /\b(?:maximum loan amount|credit agreement)\b/i.test(text))
      throw invalidSourceRecord;
    const flat = text.replace(/\s+/g, ' ')
    for (const match of flat.matchAll(
      /\b(Borrower owes Lender|Borrower who signed the Note to pay Lender|Note Amount|principal (?:sum|amount))\b/gi,
    )) {
      const clause = flat
        .slice(match.index + match[0].length, match.index + 360)
        .split(/\b(?:interest|taxes|late fee|escrow|maximum|balance)\b/i)[0]
      if (/not to exceed|up to a maximum/i.test(clause)) throw Error('Uncertain principal')
      const payment = /\$\s*((?:\d{1,3}(?:[,.]\s*\d{3})+|\d+)\s*\.\s*\d{2})(?!\d)/.exec(clause)
      if (!payment) continue
      if (/\$\s*\d/.test(clause.slice(payment.index + payment[0].length)))
        throw Error('Ambiguous payment amounts')
      const value = Number(payment[1].replace(/\D/g, '')) / 100
      if (!Number.isFinite(value) || value <= 0) throw Error('Invalid principal')
      amounts.add(value)
      if (
        /^principal sum/i.test(match[1]) &&
        /note dated.{1,150}in the $/i.test(flat.slice(0, match.index))
      )
        signed = true
      if (/^Borrower (?:owes|who signed)/i.test(match[1])) {
        signed = true
        const written = amountInWords(
          clause.replace(/((?:NO|\d{2})\s*\/100).*?Dollars/i, '$1 Dollars'),
        )
        if (written && written !== value) throw Error('Conflicting written and numeric amounts')
      }
    }
  }
  if (!signed || amounts.size !== 1) throw Error('Missing or conflicting repayment principal')
  return [...amounts][0]
}
const clean = (value) =>
  String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const directions = /^(?:[NS][EW]?|[EW])$/
const suffixes = new Map(
  'Aly Ave Blvd Cir Ct Cv Cyn Dr Hwy Ln Loop Pkwy Pl Rd Rdg Sq St Ter Trl Way Walk Xing Pass Path Pt Row'
    .split(' ')
    .map((s) => [s.toUpperCase(), s]),
)
function address(raw, city = null, zip = null, unit = null) {
  let line = clean(raw).replace(/\./g, '')
  if (
    /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|MULTIPLE|VARIOUS|TBD|NONE|NULL|VACANT|UNADDRESSED|NOT AVAILABLE|NOT PROVIDED|REDACTED|WITHHELD|UNLOCATED|UNK|NA|N A|NO NAME|NO ADDRESS|NO SITUS|N\/A|UNAVAILABLE|NOT ASSIGNED|PO BOX|MISSING)\b/.test(
      line,
    )
  )
    throw invalidSourceRecord;
  const part = /\s+(?:#\s*|(?:APT|STE|UNIT|SUITE|LOT|SPACE|SPC|BLDG)\s+#?)([A-Z\d-]+)$/.exec(line)
  if (part) {
    if (unit && unit !== part[1]) throw invalidSourceRecord;
    unit = part[1]
    line = line.slice(0, part.index)
  }
  if (
    unit &&
    (!/^[A-Z\d]+(?:-[A-Z\d]+)*$/.test(unit) ||
      /^(?:UNKNOWN|UNASSIGNED|NONE|TBD|NULL|0+)$/.test(unit))
  )
    throw invalidSourceRecord;
  const words = line.split(' ')
  const number = words.shift()
  const pre = words.length > 1 && directions.test(words[0]) ? words.shift() : null
  const post = words.length > 1 && directions.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.get(words.at(-1))
  if (suffix) words.pop()
  const street = words.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(?:APT|STE|UNIT|SUITE|LOT|SPC|SPACE|BLDG|BOX|OR|AND)\b/.test(street) ||
    words.some((w) => suffixes.has(w)) ||
    (!suffix && /\d$/.test(street))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: street,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix ?? null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    county_name: 'Cochise',
    state_code: 'AZ',
    country_code: 'US',
  }
}
function unique(items, label) {
  const set = new Set(items.filter((x) => x != null))
  if (set.size > 1) throw Error('Conflicting ' + label)
  return [...set][0] ?? null
}
function collateral(flat) {
  const sites = [
    ...flat.matchAll(
      /\bwhich (?:currently )?has the address of\s+(\d.{4,160}?\b(?:AZ|Arizona)\s+85\d{3}(?:-\d{4})?)(?![\d-])(?=.{0,45}?Property Address)/gi,
    ),
  ]
  if (sites.length > 1) throw Error('Multiple property addresses')
  if (!sites.length) return null
  const printed = sites[0][1]
    .replace(/ PI,/g, ' Pl,')
    .replace(/,?\s*\[Street\](?!\s*\[City\])/gi, ', ')
    .replace(/\[(?:Street|Ci[rt]y)\]/gi, '')
    .replace(/\s+,/g, ',')
    .replace(/\s+/g, ' ')
    .trim()
  const m = /^([^,]+), ([A-Z .'-]+),? (?:AZ|Arizona) (85\d{3})(?:-(\d{4}))?$/i.exec(printed)
  if (!m || /\b(?:UNKNOWN|TBD|NONE|UNASSIGNED|NULL)\b/i.test(m[2]))
    throw Error('Ambiguous collateral')
  const site = address(m[1], clean(m[2]), m[3])
  site.plus_four_postal_code = m[4] ?? null
  return { site, printed }
}
function parties(flat) {
  const clause =
    /among the Trustor, (.{3,200}?) \(herein ["“]Borrower/i.exec(flat)?.[1] ??
    /\([AB]\)\s*["“]?Borrower["”]?\s*is\s+(.{3,220}?)\s+Borrower is the trustor/i.exec(flat)?.[1]
  if (!clause) return []
  const borrower = clause
    .replace(/, (?:husband and wife|wife and husband)\b.*$/i, '')
    .replace(/,? (?:FKA|AKA) [A-Z .'-]+(?=,)/i, '')
    .replace(
      /, (?:A MARRIED COUPLE|AN? (?:UNMARRIED|SINGLE|MARRIED) (?:MAN|WOMAN)|HUSBAND AND WIFE)\.?$/i,
      '',
    )
    .replace(/\.$/, '')
  if (
    !/\b(?:AND|TRUSTEE|TRUST)\b/i.test(borrower) &&
    /^[A-Za-z0-9 .,'-]+\b(?:LLC|INC|CORPORATION|LTD)$/i.test(borrower)
  )
    return [{ type: 'company', value: { name: borrower, sunbiz_document_number: null } }]
  const names = borrower.split(/\s+AND\s+/i)
  if (
    names.some(
      (s) =>
        !/^[A-Z'-]+(?: [A-Z'-]+\.?)? [A-Z'-]+$/i.test(s) ||
        /\b(?:AKA|FKA|TRUST|TRUSTEE|ESTATE|LLC|INC|CORP|BANK|COMPANY|II|III|JR|SR)\b/i.test(s),
    )
  )
    return []
  return names.map((s) => {
    const parts = s
      .replace(/\./g, '')
      .split(' ')
      .map((x) => x[0].toUpperCase() + x.slice(1).toLowerCase())
    return {
      type: 'person',
      value: {
        first_name: parts[0],
        last_name: parts.at(-1),
        middle_name: parts.length === 3 ? parts[1] : null,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    }
  })
}
function party(readings, label) {
  const re = new RegExp(
    '["“]' +
      label +
      '["”]? is ([A-Z0-9 &.,\\x27-]{2,115}?)\\. (?:' +
      label +
      ' is|' +
      label +
      "'s mailing address)",
    'i',
  )
  return unique(
    readings.map((t) => re.exec(t.replace(/\s+/g, ' '))?.[1]?.replace(/(P\.A|Inc)$/i, '$1.')),
    label,
  )
}
function terms(pages, number, recorded) {
  const readings = [pages.map((p) => p.vision || p.tesseract || p.livetext || '').join('\n')]
  if (pages.every((p) => p.livetext)) readings.push(pages.map((p) => p.livetext).join('\n'))
  const texts = readings.map((t) => t.replace(/\s+/g, ' '))
  const flat = texts[0]
  if (
    !/DEED OF TRUST/i.test(flat) ||
    !/irrevocably grants and conveys/i.test(flat) ||
    !texts.some((t) => /located in the County of Cochise\b/i.test(t))
  )
    throw invalidSourceRecord;
  const sites = texts.map(collateral).filter(Boolean)
  if (!sites.length) throw Error('No printed collateral')
  unique(
    sites.map((s) => JSON.stringify(s.site)),
    'collateral',
  )
  const { printed, site } = sites[0]
  if (/\d{3}-\d{2}-\d{3}[A-Z]?\s*(?:,|&|and)\s*\d{3}-\d{2}-\d{3}/i.test(flat))
    throw Error('Multiple collateral parcels')
  const amount = principal(texts)
  const dateFor = (re) =>
    unique(
      texts.flatMap((t) => Array.from(t.matchAll(re), (m) => parseDate(m[1]))),
      'loan dates',
    )
  const note = dateFor(
    /(?:promissory note (?:signed by Borrower and )?dated|Borrower's note dated) (.{8,23})/gi,
  )
  const end = dateFor(/(?:debt in full not later than|due and payable on) (.{8,23})/gi)
  if (note > recorded || (end && end <= (note || recorded))) throw Error('Conflicting loan dates')
  const min = unique(
    texts.flatMap((t) =>
      Array.from(t.matchAll(/\bMIN[:_ ]+([0-9-]{18,20})\b/g), (m) => m[1].replace(/-/g, '')),
    ),
    'MIN',
  )
  const people = texts.map(parties).filter((list) => list.length)
  const borrowers = JSON.parse(
    unique(
      people.map((x) => JSON.stringify(x)),
      'borrowers',
    ) || '[]',
  )
  const trustee =
    /\(herein ["“]Borrower["”]\)[,.] (?:the Trustee, )?([A-Z0-9 ,.\-']{3,85}?) \(herein ["“]Trustee/i.exec(
      flat,
    )?.[1] ?? party(readings, 'Trustee')
  const lender =
    /\bMERS\. ([A-Z0-9 ,.\-']{3,85}?) \(herein ["“]Lender/i.exec(flat)?.[1] ??
    /and the Beneficiary, ([A-Z0-9 .'-]+? Credit Union), .{0,280}?\(herein ["“]Lender/i.exec(
      flat,
    )?.[1] ??
    party(readings, 'Lender')
  const loan = {
    loan_identifier: '04003:' + number,
    recording_date: recorded,
    loan_amount: amount,
    note_amount: amount,
    loan_closing_date: null,
    loan_purpose_type:
      /\bpurchase money\b|purchase price of the Property is paid for with the money loaned/i.test(
        flat,
      )
        ? 'Purchase'
        : null,
    lien_priority_type: /\bSECOND (?:DEED OF TRUST|MORTGAGE-AZ)\b/i.test(flat)
      ? 'SecondLien'
      : null,
    note_date: note,
    end_date: end,
    loan_term_months: null,
    borrower_count: borrowers.length || null,
    lender_name: lender,
    trustee_name: trustee,
    property_address_as_written: printed,
    mers_mortgage_identification_number: min?.length === 18 && luhn(min) ? min : null,
    mortgage_type: /\bVA Case Number/i.test(flat)
      ? 'Va'
      : /\bFHA Case (?:No|Number)/i.test(flat)
        ? 'Fha'
        : null,
    note_rate_percent: null,
    prepayment_penalty_indicator: null,
    interest_rate_type: riderTicked(flat, 'Adjustable Rate Rider') ? 'Adjustable' : null,
    condominium_rider_indicator: riderTicked(flat, 'Condominium Rider'),
    planned_unit_development_rider_indicator: riderTicked(flat, 'Planned Unit Development Rider'),
    occupancy: riderTicked(flat, 'Second Home Rider') ? 'SecondHome' : null,
  }
  const parcel = unique(
    texts.flatMap((t) =>
      Array.from(
        t.matchAll(
          /\b(?:Parcel (?:ID Number|No)|A\.?P\.?N\.?|Tax ID|PIN)\s*[#.:]*\s*(\d{3}-?\d{2}-?\d{3}(?:[A-Z]|-\d{2})?)(?![A-Z\d-])/gi,
        ),
        (m) => (m[1].split('-').length === 4 ? m[1] : m[1].replaceAll('-', '').toUpperCase()),
      ),
    ),
    'parcel',
  )
  return { loan, site, borrowers, parcel }
}
async function mapPreparedRecord({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const docs = input.captures.captures
  const id = /^deed-(\d{4}-\d{1,8})-(\d{4}-\d\d-\d\d)-([1-9]\d*)-1$/.exec(docs[0]?.name)
  const dk = docs[0]?.request?.multiValueQueryString?.DK?.[0]
  if (!id || !/^\d+$/.test(dk) || docs.length !== Math.min(4, Number(id[3])))
    throw invalidSourceRecord;
  const [, number, recorded, total] = id
  if (
    new Date(recorded).toISOString().slice(0, 10) !== recorded ||
    !number.startsWith(recorded.slice(0, 4) + '-')
  )
    throw invalidSourceRecord;
  const when = recorded.slice(5) + '-' + recorded.slice(0, 4)
  const pages = []
  for (const [i, c] of docs.entries()) {
    const req = c.request,
      q = req?.multiValueQueryString
    if (
      c.name !== 'deed-' + number + '-' + recorded + '-' + total + '-' + (i + 1) ||
      !input.capture_documents?.[c.name] ||
      c.type !== 'jpg' ||
      req?.method !== 'GET' ||
      req.url !== 'https://thecountyrecorder.com/ImageHandler.ashx' ||
      Object.keys(q).length !== 2 ||
      q.DK.join() !== dk ||
      q.PN.join() !== String(i + 1)
    )
      throw invalidSourceRecord;
    const [page] = ocr(readCaptureBytes(c.name), { pages: 1, engines: true })
    const stamp = (page.vision || page.tesseract || page.livetext || '')
      .slice(0, 300)
      .replace(/\s+/g, ' ')
    if (
      !stamp.startsWith(number + ' ') ||
      !stamp.includes(when) ||
      !stamp.includes('Page ' + (i + 1) + ' of ' + total + ' ') ||
      (!i && !stamp.includes('Cochise County, AZ'))
    )
      throw invalidSourceRecord;
    pages.push(page)
  }
  const { loan, site, borrowers, parcel } = terms(pages, number, recorded)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  for (const [i, c] of docs.entries()) {
    const key = 'source_http_request_' + (i + 1)
    await writeJson(key, c.request)
    await link('source_http_request_has_source_document', key, input.capture_documents[c.name])
  }
  async function emit(type, value, key = type) {
    await writeJson(key, value)
    for (let i = 1; i <= docs.length; i++)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + i)
  }
  await emit('loan', loan)
  await emit('normalized_address', site)
  await link('loan_has_address', 'loan', 'normalized_address')
  await emit('deed', { instrument_number: number, deed_type: 'Deed of Trust' })
  await link('loan_has_deed', 'loan', 'deed')
  if (parcel) {
    await emit('parcel', { parcel_identifier: parcel })
    await link('parcel_has_loan', 'parcel', 'loan')
  }
  for (const [i, { type, value }] of borrowers.entries()) {
    const key = type + '_' + (i + 1)
    await emit(type, value, key)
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
