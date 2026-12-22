// Reads one Mecklenburg County mortgage: the register's own document page ("index-record") and the recorded
// document ("document-<globalId>"), both saved by sources/meckrod/prepare/handler.js, into the Mortgage data group.
import { load } from 'cheerio'
// Only explicit evidence defects become rejections. Reader and OCR failures propagate.
class InvalidEvidence extends Error {
  constructor(reason) {
    super(reason)
    this.reason = reason
  }
}

// ---- parser ----
// Rule-based mortgage field parser: OCR boxes -> reading-order text -> loan fields.
// No model calls. One parser for every OCR engine and county; the rules describe document
// wording (Fannie Mae/Freddie Mac uniform instruments, state-agency and commercial deeds of
// trust, home-equity liens), not a particular source.

// [text, left, top, height, width, confidence?], fractions of the page, top-left origin.

export const fieldNames = [
  'borrowers',
  'lender',
  'loan_amount',
  'note_amount',
  'note_date',
  'maturity_date',
  'term_months',
  'mers_min',
  'program',
  'prepayment_penalty',
  'parcel_id',
  'trustee_name',
  'property_address',
  'property_address_line',
  'legal_description',
  'condominium_rider',
  'pud_rider',
  'interest_rate_type',
  'loan_purpose',
  'lien_priority',
  'occupancy',
]

const MONTHS = [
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
const DATE = String.raw`([A-Za-z]{3,10}\.?\s*\d{1,2}\s*[,.]?\s*\d{4}|\d{1,2}/\d{1,2}/\d{4}\b)`
// Group boxes into rows by vertical centre (anchored on the row mean), then read left to right.
export function orderPage(items) {
  if (!items.length) return ''
  const heights = items.map((i) => i[3]).sort((a, b) => a - b)
  const tol = heights[Math.floor(heights.length / 2)] * 0.45
  const centre = (i) => i[2] + i[3] / 2
  const rows = []
  for (const it of [...items].sort((a, b) => centre(a) - centre(b))) {
    const yc = centre(it)
    const last = rows.at(-1)
    if (last && Math.abs(yc - last.yc) <= tol) {
      last.items.push(it)
      last.yc = last.items.reduce((s, i) => s + centre(i), 0) / last.items.length
    } else rows.push({ yc, items: [it] })
  }
  return rows
    .map((r) =>
      [...r.items]
        .sort((a, b) => a[1] - b[1])
        .map((i) => i[0])
        .join(' '),
    )
    .join('\n')
}

export function luhn(digits) {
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

// difflib.SequenceMatcher(None, a, b).ratio() (Ratcliff/Obershelp), for short strings.
export function similarity(a, b) {
  const matches = (alo, ahi, blo, bhi) => {
    let best = 0
    let bi = alo
    let bj = blo
    for (let i = alo; i < ahi; i++)
      for (let j = blo; j < bhi; j++) {
        let k = 0
        while (i + k < ahi && j + k < bhi && a[i + k] === b[j + k]) k++
        if (k > best) [best, bi, bj] = [k, i, j]
      }
    if (!best) return 0
    return best + matches(alo, bi, blo, bj) + matches(bi + best, ahi, bj + best, bhi)
  }
  const total = a.length + b.length
  return total ? (2 * matches(0, a.length, 0, b.length)) / total : 1
}

export function parseDate(s) {
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(s.trim())
  if (us) {
    const iso = `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`
    const time = Date.parse(iso)
    return isNaN(time) || new Date(time).toISOString().slice(0, 10) !== iso ? null : iso
  }
  const m = /^([A-Za-z]{3,10})\.?\s*(\d{1,2})\s*[,.]?\s*(\d{4})/.exec(s.trim())
  if (!m) return null
  const word = m[1].toUpperCase()
  const month = MONTHS.findIndex((name) => name === word || name.slice(0, 3) === word)
  const [day, year] = [Number(m[2]), Number(m[3])]
  // An OCR slip such as "August 73" is not a date.
  if (month < 0 || day < 1 || day > 31 || year < 1900 || year > 2100) return null
  const pad = (n, w) => String(n).padStart(w, '0')
  const iso = [pad(year, 4), pad(month + 1, 2), pad(day, 2)].join('-')
  return new Date(iso).toISOString().slice(0, 10) === iso ? iso : null
}

export function termFromDates(note, maturity) {
  if (!note || !maturity) return null
  const [y1, m1] = note.split('-').map(Number)
  const [y2, m2] = maturity.split('-').map(Number)
  if (note.slice(-2) !== maturity.slice(-2)) return null
  const months = (y2 - y1) * 12 + (m2 - m1)
  return months > 0 ? months : null
}

const deaccent = (s) => s.normalize('NFKD').replace(/\p{M}/gu, '')

// Maricopa stamps "Unofficial Document" in the middle of every page, across whatever is there.
const unstamped = (text) => text.replace(/\bUnofficial[ \t]+Document\b/gi, ' ')

// Strip only whole watermark text. Fragments can be real names.
function stripWatermark(s) {
  return s.replace(/\b(?:UNCERTIFIED|UNOFFICIAL)\s+COPY\b/gi, ' ')
}

export function cleanName(s) {
  return deaccent(s)
    .toUpperCase()
    .replace(/\bL\.?\s?L\.?\s?C\b\.?/g, 'LLC')
    .replace(/[^A-Z0-9&' ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// Vesting, marital and capacity words that are not part of a name.
const VESTING = [
  String.raw`AS (HIS|HER|THEIR) SOLE AND SEPARATE PROPERTY`,
  String.raw`(HIS|HER) SOLE AND SEPARATE PROPERTY`,
  String.raw`AS (JOINT TENANTS|TENANTS IN COMMON|COMMUNITY PROPERTY)\b.*`,
  String.raw`JOINT TENANTS\b.*`,
  String.raw`(AS )?TENANTS BY (THE|ENTIRET)\b.*`,
  String.raw`\bALSO KNOWN AS\b.*?(?=\bAND\b|$)`,
  String.raw`\bA ?K ?A\b.*?(?=\bAND\b|$)`,
  String.raw`\bAS TRUSTEES? OF\b.*`,
  String.raw`\b(BOTH|ALL) (UN)?MARRIED\b`,
  String.raw`\bAN? (UN)?MARRIED (MAN|WOMAN|PERSON|COUPLE)\b`,
  String.raw`\bAN? (SINGLE|SINGL) (MAN|WOMAN|PERSON)\b`,
  String.raw`\b(UN)?MARRIED\b`,
  String.raw`\bSINGLE (MAN|WOMAN|PERSON)\b`,
  String.raw`\b(WIFE AND HUSBAND|HUSBAND AND WIFE)\b`,
  String.raw`\b(HUSBAND|WIFE|SPOUSES?)\b`,
  String.raw`,?\s*\bA\s?N? (?:[A-Z]{2,} ){0,3}(LIMITED LIABILITY COMPANY|CORPORATION|LIMITED PARTNERSHIP|BANKING ASSOCIATION)\b.*?(?=\bAND\b|$)`,
  String.raw`\bWHO ACQUIRED TITLE AS\b.*?(?=\bAND\b|$)`,
].map((v) => new RegExp(v.replaceAll(' ', '[ \\t]+'), 'g'))

export function splitNames(raw, onePerLine = false) {
  let s = deaccent(
    raw
      .split('\n')
      .map((line) => stripWatermark(line))
      .join('\n'),
  ).toUpperCase()
  if (!onePerLine) s = s.replaceAll('\n', ' ') // a name wrapped onto the next line stays one name
  s = s.replace(/^\W*(\(A\)\s*)?\W*BORROWER\W{0,3}\s*(IS|A|I|1S|LS)?\s+/, '') // garbled label left over
  for (const v of VESTING) s = s.replace(v, ' ')
  s = s.replace(/,\s*(JR|SR|II|III|IV)\b\.?/g, ' $1') // keep a suffix with its name
  // ...and a company's form: "EXAMPLE HOLDINGS, LLC" is one borrower.
  s = s.replace(/,\s*(L\.?\s?L\.?\s?C|INC|L\.?\s?P|LTD|CORP|CO|N\.?\s?A|PLLC|LLLP)\b\.?/g, ' $1')
  const parts = s
    .split(/\s+AND\s+|,|;|\n/)
    // A second spelling after "aka" identifies the preceding borrower.
    .map((p) => p.split(/\b(?:A[./]?K[./]?A\.?|ALSO KNOWN AS)\s+/)[0])
    .map((p) => cleanName(p).replace(/^AND\s+/, ''))
    .filter(
      (p) =>
        p &&
        p.length > 2 &&
        p.includes(' ') && // one word is a city or a stray word, not a person or company
        !['A', 'AN', 'THE'].includes(p) &&
        !/\bLIABILITY\b|^AN? [A-Z]+ (?:LIMIT|CORP|COMP|PARTN)/.test(p) &&
        !/RESID|ADDRESS|AGREEMENT|INSTRUMENT|SUBMITTER/.test(p) && // boilerplate, not a name
        // A number belongs to an address, except in a company's name ("SAMPLE 22D LLC",
        // "4 OAKS HOLDINGS INC"): one ending in its company form, with no ZIP or street word.
        (!/\d/.test(p) ||
          (/\b(?:LLC|L\.?L\.?C|INC|LP|LTD|CORP|CO|PLLC|LLLP|COMPANY|CORPORATION)\.?$/.test(p) &&
            !/\b\d{5}\b|\b(?:STREET|ST|AVENUE|AVE|ROAD|RD|SUITE|STE|DRIVE|DR|BLVD|LANE|LN|WAY|BOX|UNIT|APT|HWY|PKWY|CT|PL)\b/.test(
              p,
            ))),
    )
  // "X AND Y, WHO ACQUIRED TITLE AS X, A SINGLE MAN, AND Y" names two people, not three.
  return parts.length ? [...new Set(parts)] : null
}

// The party named just before a defined term: 'and ACME BANK, a Florida corporation, whose
// address is ... (herein "Lender")', 'Example Mortgage, LLC ("Lender")', '; Example Law, as
// trustee ("Trustee")'. The name runs from the nearest opening word or sentence break up to
// its description (", a ...", ", whose address ...", ", as trustee"). Null when unclear.
// The term may be plural ('(the "Mortgagors")') or give a second name for the role
// ('(herein, the "Lender" or "Mortgagee")').
export function namedBefore(flat, role) {
  // '... (herein "Lender")' or '..., hereinafter called the Lender.'
  const term = new RegExp(
    String.raw`\(([^()]{0,80}?)["“”']{1,2}` +
      role +
      String.raw`s?["“”']{0,2}(?:\s*(?:or|and)\s*["“”']{1,2}[A-Za-z]+s?["“”']{0,2})?\s*\)|,?\s*(?:herein(?:after)?\s+)?called\s+(?:the\s+)?["“”']?` +
      role +
      String.raw`\b`,
    'g',
  )
  for (const t of flat.matchAll(term)) {
    // Several parties under one term ("collectively ... as the "Lender"") have no one name.
    // "collectively referred to, whether singular or plural" is also boilerplate for one party:
    // it names several only when they hold shares ("as to a 37.55% undivided interest").
    const prefix = t[1] ?? ''
    if (/\b(?:Bond|Owner|Borrower)\b/i.test(prefix)) continue
    const window = flat.slice(Math.max(0, t.index - 320), t.index)
    const before = window.split(')').at(-1)
    if (
      /\bcollectively\b/i.test(prefix) &&
      (!/\bsingular or plural\b/i.test(prefix) || /undivided interest|\d\s*%/i.test(before))
    )
      continue
    // The window's first character opens a name only at the start of the text or after a ")".
    const whole = t.index <= 320 || before.length < window.length
    const starts = [
      ...before.matchAll(
        // Word openers before "^", so a name at the very start is not read as "to NAME".
        /(?:\b(?:between|among|to|in favor of|for the benefit of|nominee for|by|and)\s+|(?<=\d)and\s+|(?<!\b[A-Z]|\b(?:Co|Inc|Corp|Ltd|St|Jr|Sr|Mr|Mrs|Ms|Dr|N\.A))\.\s+|[;:]\s+|^)(?=\S)/g,
      ),
    ]
      .filter((s) => s.index > 0 || s[0] !== '' || whole)
      .reverse()
    for (const s of starts) {
      // "and" opens a name only after the other party ('JANE DOE ("Borrower"), and ...').
      if (
        /\band\s+$/.test(s[0]) &&
        !/(?:^|,|\d{5}|Borrower|Mortgagor|Grantor|Trustor|[;"”/])\s*$/.test(
          before.slice(0, s.index),
        )
      )
        continue
      const rest = before.slice(s.index + s[0].length)
      // Never reach back across the other party's own defined term.
      if (/["“”'](?:Owner|Borrower|Grantor|Mortgagor|Trustor)s?\b/i.test(rest)) break
      const described =
        /,?\s+(?:an?|whose|its|which|organized|having|with|as|being|and its successors)\s/i.exec(
          rest,
        )
      const name = (described ? rest.slice(0, described.index) : rest)
        .replace(/^[\s;:.,]*(?:the\s+)?/i, '')
        .replace(/^(?:Mortgagee|Beneficiary|Lender|Trustee)\b[\s,]*/i, '')
        .replace(/[\s,]+(?:and)?$/i, '')
      if (!/^[A-Z0-9]/.test(name) || name.length > 100) continue
      // The tail of an address is not a name: look further back.
      if (
        /\b\d{5}(?:-\d{4})?$|\b(?:P\.?\s?O\.? Box|Street|St|Ave|Avenue|Road|Rd|Suite|Drive|Dr|Blvd|Lane|Way)\b/i.test(
          name,
        )
      )
        continue
      if (/\b(?:Borrower|Mortgagor|Grantor|Trustor|address)\b/i.test(name)) break
      return name
    }
  }
  return null
}

function tidyLender(value) {
  let v = stripWatermark(value).split(
    /(?:^|[\s.]+)Lender\s*is\s*an?\b|\s+Lender'?s address|\.\s+Lender\b|,\s+an?\s+(?=[A-Za-z])|\s+as\s+(?:beneficiary|lender|mortgagee)\b|\s*\((?:herein\w*|the)?\s*["“”]|\.?\s+(?:ICE Mortgage Technology|Wolters Kluwer|DocMagic|Ellie Mae)\b|\s+whose address\b/i,
  )[0]
  v = v.replace(/^[ .,;:(|]+|[ .,;:]+$/g, '') // a watermark line reads as "(" or "|"
  if (!v || /^an?\s+(?!&)|organized and existing/i.test(v)) return null // "A & D MORTGAGE" is a name
  return v.replace(/[^A-Za-z]/g, '').length >= 5 ? v : null // a few stray letters are not a lender
}

// A figure like 150,228.00 / 150.228.00 / 1,443, 750.00 / 325,000. / 513,739.0 / 6,037,000/00.
// Thousands may use "," or "." (OCR swaps them); only a final two-digit group counts as cents.
const MONEY = String.raw`(\d{1,3}(?:\s?[.,]\s?\d{3})+|\d{4,9})(?:\s?[.,/]\s?(\d{1,2}))?(?!\d)`
function amountOf(whole, decimals) {
  const value = Number(whole.replace(/\D/g, '') + '.' + (decimals?.length === 2 ? decimals : '00'))
  return value >= 1000 ? value : null // a loan amount, never a fee or a misread cents figure
}

export function extract(input) {
  const text = unstamped(deaccent(input))
  const flat = text.replace(/\s+/g, ' ')

  const mers_min =
    [...flat.matchAll(/\bMIN\b[^\d]{0,24}(\d[\d -]{16,26}\d)(?!\d)/gi)]
      .map((m) => m[1].replace(/\D/g, ''))
      .find((digits) => digits.length === 18 && luhn(digits)) ?? null

  // A recording fee or credit limit is not evidence of a note amount.
  const note = /(?:\bpromissory note\b|[“"]Note[”"] means\b)/i.exec(flat)
  const definition = note
    ? flat.slice(note.index, note.index + 900).split(/later than|[“"]Riders/i)[0]
    : ''
  const amountPattern = new RegExp(String.raw`\$\s*` + MONEY, 'i')
  const debt = definition.split(
    /\b(?:credit limit|late charge|recording fee|prepayment fee|prior loan|maximum (?:principal|credit))\b/i,
  )[0]
  const stated =
    amountPattern.exec(debt) ??
    new RegExp(
      String.raw`(?<!maximum )(?<!prior )(?:principal (?:amount|sum)|note amount)(?:(?!credit limit|fee|tax|late charge|maximum|prior loan)[^$]){0,160}` +
        amountPattern.source,
      'i',
    ).exec(flat)
  // Numeric terms need an explicit principal or note context. Do not choose between competing values.
  const amounts = [...debt.matchAll(new RegExp(amountPattern.source, 'gi'))]
  const loan_amount = stated && amounts.length <= 1 ? amountOf(stated[1], stated[2]) : null
  const note_amount =
    (debt && amountPattern.test(debt)) || /\bnote amount\b/i.test(stated?.[0] ?? '')
      ? loan_amount
      : null

  // Dates. "the 9th day of May, 2025" reads as "May 9, 2025".
  const dated = flat
    .replace(/_+/g, ' ')
    .replace(
      /\b(\d{1,2})\s*(?:st|nd|rd|th)?\s+day\s+of\s+([A-Za-z]{3,10})\.?,?\s*(\d{4})/gi,
      '$2 $1, $3',
    )
  const noteMatch =
    new RegExp(String.raw`promissory note dated\s+(?:as of\s+)?` + DATE, 'i').exec(dated) ??
    new RegExp(String.raw`\bnote,?\s+dated\s+(?:as of\s+)?` + DATE, 'i').exec(dated) ??
    new RegExp(String.raw`\bNote\b[^.]{0,40}?\bdated\s+` + DATE, 'i').exec(dated) ??
    (/\bnote\b[^.]{0,50}\bdated the same date as this\b/i.test(dated)
      ? new RegExp(String.raw`\bDate:\s*` + DATE).exec(dated)
      : null)
  const note_date = noteMatch ? parseDate(noteMatch[1]) : null
  const maturityMatch =
    new RegExp(
      String.raw`(?:pay|debt|amounts? due|payments?|loan|balance|principal)\b[^.]{0,120}?\blater than\s+` +
        DATE,
      'i',
    ).exec(dated) ??
    // Credit lines, balloon and commercial notes state the maturity date directly.
    new RegExp(
      String.raw`(?:maturity date,?\s*(?:of|is|shall be)?|upon maturity(?:\s+on)?|matures? on|maturing on|(?:balance|principal|note) (?:is )?due (?:and payable )?(?:upon|on))\s*,?\s*` +
        DATE,
      'i',
    ).exec(dated)
  const maturity_date = maturityMatch ? parseDate(maturityMatch[1]) : null

  const years = /\b(?:loan|note) term\s*(?:of|:|is)?\s*(\d{1,2})\s+years\b/i.exec(dated)

  // Borrower(s)
  let raw = null
  let m =
    /(?:\(A\)\s*\W{0,2}Borrower\W{0,3}|Borrower[»"”'’])\s*(?:is|a|i|1s|ls)\s+(.+?)(?:,?\s*curren\w*\s+resid|,?\s*\w*ntly\s+\w*s\w?ding\b|\s+residing\s+at\b|\.?\s*Borrower is t\w{0,3}\s|\n\s*Borrower is|[\s•.]*\(B\)|[\s•.]*["“]?Lender["”]?\s+is\b)/is.exec(
      text,
    )
  if (m && m[1].length < 300) raw = m[1]
  if (raw === null) {
    // A grantor, owner or preparer can be a different party from the note borrower.
    m = /^\s*Borrowers?\s*:\s*([^\n]{2,180})$/im.exec(text)
    if (m) raw = m[1].trim()
  }
  if (raw === null) {
    // A private lender's heading: 'TRUSTOR: Example Homes, LLC, an Arizona ... ("Borrower")'.
    m = /\bTRUSTOR:?\s+([A-Z][^()]{2,160}?)\s*\(\s*["“”']{0,2}\s*Borrower\b/.exec(flat)
    if (m) raw = m[1]
  }
  if (raw === null) {
    raw = namedBefore(flat, 'Borrower')
  }
  const borrowers = raw === null ? null : splitNames(raw)

  // Lender
  let lender = null
  for (const l of text.matchAll(
    /(?:\([A-Z]\)\s*\W{0,2}(?:The\s+)?[LDBbl]?[eE]nder\W{0,3}\w?|Lender[»"”'’]\w?)\s*(?:is\b|Ys\b|1s\b|ls\b|[;:])\s*([^\n]+)/gi,
  )) {
    lender = tidyLender(l[1])
    // "the beneficiary ..." is wording; "The Federal Savings Bank" is a name.
    if (lender && !/^[Tt]he\s+[a-z]/.test(lender)) break
    lender = null
  }
  if (lender === null) {
    // A nominee or beneficiary need not be the lender.
    const named = namedBefore(flat, 'Lender')
    if (named) lender = tidyLender(named)
  }
  if (lender === null) {
    m =
      /\band\s+([A-Z][A-Za-z0-9 .,&'-]{2,80}?),\s+whose address is[^()]{0,200}\(referred to below as "?Lender"?\)/.exec(
        flat,
      )
    if (m) lender = tidyLender(m[1])
  }
  if (lender === null) {
    const listed = /^\s*Lender:\s*([^\n]+)/im.exec(text)
    if (listed) lender = tidyLender(listed[1])
  }
  if (
    lender &&
    /\b(?:MERS|Mortgage Electronic Registration Systems|as nominee|under the laws)\b/i.test(lender)
  )
    lender = null
  const program = /\bFHA (?:Case (?:No|Number|#)|Deed of Trust|Mortgage)|Modified for FHA\b/i.test(
    flat,
  )
    ? 'FHA'
    : /\bVA (?:Case (?:No|Number|#)|Guaranteed Loan)|Modified for VA\b/i.test(flat)
      ? 'VA'
      : /\bUSDA (?:Rural Development Loan|Guaranteed Loan)\b/i.test(flat)
        ? 'USDA'
        : /\bConventional (?:Loan|Mortgage)\b/i.test(flat)
          ? 'Conventional'
          : null
  const prepayment_penalty =
    /\b(?:no prepayment penalty|without (?:a )?prepayment penalty)\b/i.test(flat)
      ? false
      : /\b(?:a prepayment penalty (?:applies|is required)|subject to a prepayment penalty)\b/i.test(
            flat,
          )
        ? true
        : null

  return {
    borrowers,
    lender,
    loan_amount,
    note_amount,
    note_date,
    maturity_date,
    term_months: termFromDates(note_date, maturity_date) ?? (years ? Number(years[1]) * 12 : null),
    mers_min,
    program,
    prepayment_penalty,
    parcel_id: parcelId(text),
    ...instrumentFacts(text),
  }
}

// Parcel (tax account) number as printed on the instrument: next to the property address
// ("APN #:", "Parcel ID Number:", "Tax/Parcel ID Number:") or in the header ("PIN:", which on
// these forms is the Parcel Identification Number). Specific labels win over "PIN".
// ---------- facts the instrument states about itself ----------

// The riders list ('"Riders" means ... [X] Adjustable Rate Rider [ ] Condominium Rider ...').
// A missing checkmark or uncertain OCR glyph leaves the election unknown.
const CHECKED = /^(?:[xX×☒☑✓✔Ⓧ]|\[\s*[xX×✓✔]\s*\])$/
const EMPTY = /^(?:\[\s*\]|☐|□)$/

function riderMark(window, name) {
  const words = name
    .replace(/\./g, String.raw`\.?`)
    .split(' ')
    .join(String.raw`\s*`)
  const m = new RegExp(String.raw`(\[\s*[^\]\s]?\s*\]|\S{0,4})\s*` + words, 'i').exec(window)
  if (!m) return null
  const mark = m[1]
  if (CHECKED.test(mark)) return true
  if (EMPTY.test(mark)) return false
  // Nothing in front of the name, or the end of the previous rider's name.
  if (mark === '' || /^(?:ider|der|er|r|s)$/i.test(mark)) return 'absent'
  return null
}

export function riderTicked(flat, name) {
  // The definition's label may be garbled; the list's own lead-in then finds it.
  const list =
    /"?Riders"?\s*means/i.exec(flat) ??
    /following Riders are to be|check box(?:es)? as applicable/i.exec(flat)
  if (!list) return null
  const window = flat.slice(list.index, list.index + 900)
  const mark = riderMark(window, name)
  return mark === 'absent' ? null : mark
}

// An address ends at its ZIP code; without one, at the defined term or the next clause that
// OCR ran into it ('(herein "Property', 'Address")', 'This Property includes').
function trimAddress(v) {
  // The ZIP comes after the street and city: a 5-digit house number ("12345 Main") is not it.
  const zip = /^(.*?\b(?:NC|North Carolina)[,\s]+[0-9]{5}(?:-\d{4})?)(?!\d)/i.exec(v)
  if (
    zip &&
    /^[ ,;/]*(?:\d+\s+[a-z]|#|APT\b|UNIT\b|SUITE\b|STE\b|AND\s+\d|&\s*\d)/i.test(
      v.slice(zip[0].length),
    )
  )
    throw new InvalidEvidence('AMBIGUOUS_PROPERTY_ADDRESS')
  if (zip) return zip[1]
  return v.split(
    /\s*\(\s*(?:herein\s*)?["“”']{0,2}\s*Property\b|["“”']{1,2}\s*Property Address|\bAddress["”']*\)|\bThis Property includes|\bTOGETHER\b/i,
  )[0]
}

// The form's "[Street]" and "[City]", as OCR reads them: they end the part before them.
const ADDRESS_LABEL = /[[(|]\s*(?:Str|Ci[lt])\w*\s*[\])|!]?|\bIStre\w*/gi

// Street and city labels printed under the blanks: "[Street]", "(City]", "[Zip Codel".
function tidyPhrase(v, max) {
  const t = stripWatermark(v)
    .replace(
      /[[(|]\s*(?:Str\w*|Ci[lt]\w*|Zip\s*Cod\w*|State|County)\s*[\])|!]?|\b(?:city|street)l\b|\bIStre\w*/gi,
      ' ',
    )
    .replace(/[[(]\s*(?:Type|Name) of Recording Jurisd\w*\s*[\])|]/gi, ' ')
    .replace(/\s[|!]+(?=\s)/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:,.]+|[\s:,(]+$/g, '')
    .trim()
  return t.length >= 6 ? t.slice(0, max) : null
}

// Only phrases that identify the collateral. Never use a party's mailing or return address.
// Preserve street and unit tokens exactly, even if they resemble fragments of a watermark.
function collateralAddresses(input) {
  const text = unstamped(input).replace(/[ \t]+/g, ' ')
  // OCR can read the quote before the form's defined term as an i or apostrophe.
  // Normalize the label alone, leaving the street, unit and ZIP untouched.
  const flat = text.replace(/\s+/g, ' ')
    .replace(/\(\s*(?:i\s+|['’]\s*)Property Address\b/gi, '("Property Address')
    .replace(/\(Zip Code\)\s+herein\s+["“']Property Address\b/gi, '(Zip Code) (herein "Property Address')
  const found = []
  function add(value) {
    const printed = trimAddress(value).replace(/_+/g, ' ').trim()
    const clean = (line) =>
      line
        .replace(/[\[(]\s*(?:Zip\s*Code|State)\s*[\])]/gi, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[ ,:]+|[ ,:]+$/g, '')
    const written = clean(printed.replace(ADDRESS_LABEL, ' '))
    const line = clean(printed.replace(ADDRESS_LABEL, ', '))
    if (written) found.push({ written, line })
  }
  for (const m of text.matchAll(/\bProperty Address\s*[:#]\s*([^\n]{1,200})/gi)) {
    if (
      !/\b(?:mailing|previous|prior|other|former|return|borrower|lender|trustee|grantor|beneficiary)(?:['’]s)?[ :]*$/i.test(
        text.slice(0, m.index),
      )
    ) {
      const next = text.slice(m.index + m[0].length)
      if (/^\n\s*(?:#|APT\b|UNIT\b|SUITE\b|STE\b)/i.test(next))
        throw new InvalidEvidence('AMBIGUOUS_PROPERTY_ADDRESS')
      add(m[1])
    }
  }
  for (const m of flat.matchAll(
    /\bhas the (property )?address of,?\s+(.{1,210}?)(?=\s*\(\s*(?:herein\s+)?["“]{0,2}Property Address|TO HAVE AND TO HOLD|TOGETHER WITH|Borrower covenants|\bhas the address of|$)/gi,
  )) {
    const before = flat.slice(Math.max(0, m.index - 140), m.index)
    const after = flat.slice(m.index + m[0].length)
    if (
      /\b(?:Borrower|Lender|Trustee|Beneficiary|MERS|Bank|Company|LLC|Inc)\b[^.;]{0,50}$/i.test(
        before,
      )
    )
      continue
    if (
      m[1] ||
      /\b(?:property|premises)\s+(?:which\s+)?(?:currently\s+)?$/i.test(before) ||
      /^\s*\(\s*(?:herein\s+)?["“]{0,2}Property Address/i.test(after)
    )
      add(m[2])
  }
  for (const m of flat.matchAll(
    /\b(?:Real Property or its address is commonly known as|Premises located at|Property Street Address|(?:Real Property|Premises) with an address of):?\s+(\d.{5,180}?\b\d{5}(?:-\d{4})?\b)/gi,
  )) {
    const before = flat.slice(Math.max(0, m.index - 55), m.index)
    if (
      /\b(?:prior|previous|former|mailing|return|other|borrower|lender|grantor|trustee)(?:['’]s)?[ :]*$/i.test(
        before,
      )
    )
      continue
    add(m[1] + flat.slice(m.index + m[0].length, m.index + m[0].length + 28))
  }
  return found
}

export function instrumentFacts(input) {
  const text = unstamped(input)
  const flat = text.replace(/\s+/g, ' ')
  // Trustee of a deed of trust: '(C) "Trustee" is NAME.' or '... to NAME, as trustee'.
  let trustee_name = null
  const t =
    /"?Trustee"?\s+is\s+(.+?)(?:\.\s+Trustee'?s (?:mailing )?address|,?\s+whose address|\.\s+The term|\s*\(\W{0,2}Trustee\b|\s+Trustee'?s address|\s+with an address|\.\s*\(D\))/i.exec(
      flat,
    )
  if (t) trustee_name = tidyPhrase(t[1].replace(/^.*\b(?:Instrument|Agreement)\s+is\s+/i, ''), 120)
  // '...; Example Law, as trustee ("Trustee"); and ...'
  if (!trustee_name) {
    const named = namedBefore(flat, 'Trustee')
    if (named) trustee_name = tidyPhrase(named, 120)
  }
  if (!trustee_name) {
    const to = /\bto\s+([A-Z][A-Za-z0-9 .,&'-]{3,80}?),\s+(?:as\s+)?trustee\b/.exec(flat)
    if (to) trustee_name = tidyPhrase(to[1], 120)
  }
  const candidates = collateralAddresses(text)
  const property_address = candidates[0]?.written ?? null
  const property_address_line = candidates[0]?.line ?? null
  // Legal description as written (often "See Exhibit A") before the address clause.
  let legal_description = null
  const l =
    /(?:described property located in the|following described (?:real )?property)(?:(?!APN|A\.P\.N|Parcel|Tax\b)[^:]){0,160}?(?::|County of [A-Za-z]+\s*\.|(?:[[(]\s*(?:Type|Name) of Recording Jurisd\w*\s*[\])|]\s*){2})\s*(.{6,1500}?)(?=\s+(?:APN|A\.P\.N|Parcel ID|Tax\s*\/?\s*Parcel|(?:which\s+)?(?:currently\s+)?has the address|Property Address|TOGETHER WITH|TO HAVE AND TO HOLD))/i.exec(
      flat,
    )
  if (l) legal_description = tidyPhrase(l[1], 600)
  if (!legal_description) {
    // The lead-in was lost but the instrument points to its exhibit: 'SEE LEGAL DESCRIPTION
    // ATTACHED HERETO AND MADE A PART HEREOF AS "EXHIBIT A".', 'more particularly described
    // on Exhibit A attached hereto and incorporated herein'.
    const see =
      /\b(SEE\s+(?:ATTACHED\s+)?(?:LEGAL DESCRIPTION|EXHIBIT|SCHEDULE)\b.{0,120}?)(?:\.(?=\s)|(?=\s+(?:APN|A\.P\.N|Parcel|which|BORROWER|TOGETHER|TO HAVE|The Real Property or its address)))/i.exec(
        flat,
      ) ??
      /more particularly described (?:on|in)\s+((?:the\s+)?Exhibit\s*"?A"?.{0,80}?)(?=\s*\(|\.\s)/i.exec(
        flat,
      )
    if (see) legal_description = tidyPhrase(see[1], 600)
  }
  // A page footer read into the text ("TEXAS-Single Family-Fannie Mae/Freddie Mac UNIFORM
  // INSTRUMENT") is not part of the description.
  if (legal_description)
    legal_description = tidyPhrase(
      legal_description.split(
        /\s+\S{0,8}\s*-?\s*(?:Sing\w*\s+Famil|Fannie\s*Ma[ce]|UNIFORM INSTRUMENT)/i,
      )[0],
      600,
    )
  const condominium_rider = riderTicked(flat, 'Condominium Rider')
  const pud_rider = riderTicked(flat, 'Planned Unit Development Rider')
  const arm = riderTicked(flat, 'Adjustable Rate Rider')
  const interest_rate_type =
    arm === true || /\badjustable[- ]rate (?:note|loan)\b/i.test(flat)
      ? 'Adjustable'
      : /\bfixed[- ]rate (?:note|loan)\b/i.test(flat)
        ? 'Fixed'
        : null
  const second = riderTicked(flat, 'Second Home Rider')
  const loan_purpose = /\bpurchase money (?:mortgage|deed of trust|loan)\b/i.test(flat)
    ? 'Purchase'
    : /\bloan purpose\s*:\s*refinance\b/i.test(flat)
      ? 'Refinance'
      : null
  const lien_priority =
    /\b(?:this (?:deed of trust|mortgage|instrument) (?:is|creates) (?:a )?|lien priority\s*:\s*)second lien\b/i.test(
      flat,
    )
      ? 'SecondLien'
      : /\b(?:this (?:deed of trust|mortgage|instrument) (?:is|creates) (?:a )?|lien priority\s*:\s*)first lien\b/i.test(
            flat,
          )
        ? 'FirstLien'
        : null
  return {
    trustee_name,
    property_address,
    property_address_line,
    legal_description,
    condominium_rider,
    pud_rider,
    interest_rate_type: interest_rate_type,
    loan_purpose: loan_purpose,
    lien_priority: lien_priority,
    occupancy: second === true ? 'SecondHome' : null,
  }
}

const PARCEL_LABELS = [
  String.raw`A\.?\s?P\.?\s?N\.?\s*\/\s*Tax\s*I\.?D\.?`,
  String.raw`A\.?\s?P\.?\s?N\.?`,
  String.raw`Assessor'?s?\s+Parcel\s*(?:No\.?|Number|#|I\.?D\.?)`,
  String.raw`Tax\s*\/?\s*Parcel\s*(?:I\.?D\.?)?\s*(?:No\.?|Number\(?s?\)?|#)?`,
  String.raw`Parcel\s*(?:I\.?D\.?|Identification)\s*(?:No\.?|Number\s*\(?s?\)?|#)?`,
  String.raw`Tax\s+Account\s+Number\(?s?\)?(?:\s+of\s+Real\s+Property)?`,
  String.raw`Tax\s+I\.?D\.?\s+or\s+PIN\s*#?`,
  String.raw`(?:Property|Folio)\s*(?:I\.?D\.?|No\.?|Number)`,
  String.raw`(?:Real Property\s+)?tax identification number is`,
  String.raw`Parcel\s*(?:No\.?|Number|#)`,
  String.raw`\bPIN\b`,
].map(
  (label) =>
    new RegExp(String.raw`(?:^|[^A-Za-z])(?:` + label + String.raw`)\s*[#:.]?\s*[#:]?\s*(.*)`, 'i'),
)

export function parcelId(text) {
  const lines = text.split('\n')
  for (const label of PARCEL_LABELS) {
    for (const [i, line] of lines.entries()) {
      const m = label.exec(line)
      if (!m) continue
      // The value follows the label, or sits alone on the next line.
      const rest = m[1].trim() || (lines[i + 1] ?? '').trim()
      const token = /^[A-Z0-9][A-Z0-9.-]*[A-Z0-9]/i.exec(rest.split(/\s+which\b/i)[0])?.[0]
      if (!token) continue
      const digits = token.replace(/\D/g, '')
      // A parcel number has digits; an 18-digit Luhn-valid number is a MERS MIN, not a parcel.
      if (digits.length < 4 || (digits.length === 18 && luhn(digits))) continue
      return token.replace(/[.]$/, '').toUpperCase()
    }
  }
  return null
}

// ---- checks ----
// Consistency checks that need no model and no second source: they compare what the
// instrument says with itself and with the county index. They do not change any field;
// they label each record so a county gate (and the transform) can judge the extraction.

const SMALL = {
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
const SCALE = {
  THOUSAND: 1e3,
  MILLION: 1e6,
  BILLION: 1e9,
}
const WORDS = [...Object.keys(SMALL), 'HUNDRED', ...Object.keys(SCALE)]

// Map an OCR token to a number word, tolerating one slip ("THOUSAN", "SEVENTV").
function numberWord(token) {
  const t = token.toUpperCase().replace(/[^A-Z]/g, '')
  if (t.length < 3) return t === 'AND' ? 'AND' : null
  if (t === 'AND') return 'AND'
  if (WORDS.includes(t)) return t
  // OCR reads a capital T as I: "IWO", "Iwo", "IHIRTY".
  if (t[0] === 'I' && WORDS.includes('T' + t.slice(1))) return 'T' + t.slice(1)
  let best = null
  let score = 0.85
  for (const w of WORDS) {
    const r = similarity(t, w)
    if (r >= score) [best, score] = [w, r]
  }
  return best
}

// The loan amount as written in words before "Dollars", e.g.
// "TWO HUNDRED NINE THOUSAND AND 00/100 Dollars (U.S. $209,000.00)". Null when absent.
export function amountInWords(text) {
  const flat = text.replace(/\s+/g, ' ')
  for (const m of flat.matchAll(/Dollars/gi)) {
    // "... DOLLARS AND 85 CENTS": the cents follow; read at the next "Dollars".
    if (/^\s*AND\s+(?:\d{2}|NO)\s+CENTS/i.test(flat.slice(m.index + 7, m.index + 30))) continue
    const before = flat.slice(Math.max(0, m.index - 260), m.index)
    // Cents: "AND 00/100", "AND NO/100", "and 95/100ths"; asterisks and dashes are filler.
    const cents =
      /(\d{2}|NO)\s*\/\s*100(?:THS)?[\s*.-]*$/i.exec(before) ??
      /DOLLARS\s+AND\s+(\d{2}|NO)\s+CENTS[\s*.-]*$/i.exec(before) // "... DOLLARS AND 85 CENTS Dollars"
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
    if (value >= 1000) return value
  }
  return null
}

const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000

export function checkRecord(
  record,
  texts, // reading-order text of each engine
  recordDate, // from the county index receipt
) {
  let amount_words = 'skip'
  if (record.loan_amount !== null) {
    const written = texts.map(amountInWords).filter((v) => v !== null)
    if (written.length)
      amount_words = written.every((v) => v === record.loan_amount) ? 'pass' : 'fail'
  }
  let dates = 'skip'
  const recorded = /^\d{4}-\d{2}-\d{2}/.exec(recordDate)?.[0]
  if (record.note_date || record.end_date) {
    dates = 'pass'
    if (record.note_date && recorded && days(record.note_date, recorded) < -1) dates = 'fail'
    if (record.note_date && record.end_date && record.end_date <= record.note_date) dates = 'fail'
    // A note years older than its recording is possible (modifications) but worth a look.
    if (dates === 'pass' && record.note_date && recorded && days(record.note_date, recorded) > 730)
      dates = 'warn'
  }
  const term =
    record.term_months === null
      ? 'skip'
      : record.term_months % 12 === 0 && record.term_months <= 600
        ? 'pass'
        : 'warn'
  const engines = record.review.some((r) => r.startsWith('engines disagree')) ? 'fail' : 'pass'
  return { amount_words, dates, term, engines }
}

// ---- lexicon ----
// Extraction record -> Elephant lexicon `loan` (Mortgage data group).
//
// Follows the published `loan` class (lexicon manifest, 2026-12): 22 required keys, all
// nullable except `loan_identifier` ("<FIPS>:<instrument>"). Values come from the document
// as extracted, or from the county index receipt (recording date). Nothing is inferred
// beyond the parser's own rules; a field the document did not show stays null.

export const loanKeys = [
  'borrower_count',
  'condominium_rider_indicator',
  'end_date',
  'interest_rate_type',
  'lender_name',
  'lien_priority_type',
  'loan_amount',
  'loan_closing_date',
  'loan_identifier',
  'loan_purpose_type',
  'loan_term_months',
  'mers_mortgage_identification_number',
  'mortgage_type',
  'note_amount',
  'note_date',
  'note_rate_percent',
  'occupancy',
  'planned_unit_development_rider_indicator',
  'prepayment_penalty_indicator',
  'property_address_as_written',
  'recording_date',
  'trustee_name',
]

const list = (v) => (Array.isArray(v) && v.length ? v : null)

// Dates that cannot be true are left out rather than published: a note dated after its own
// recording, a maturity on or before the note date, or a term over 50 years (an OCR misread
// such as 2086 for 2056). The extraction record keeps them, flagged by its checks.
function possibleDates(record) {
  let note = record.note_date ?? null
  let end = record.end_date ?? null
  let term = record.term_months ?? null
  const recorded = /^\d{4}-\d{2}-\d{2}/.exec(record.recordDate)?.[0]
  if (note && recorded && note > recorded) {
    note = null
    term = null
  }
  if ((end && (end <= recorded || (note && end <= note))) || (term !== null && term > 600)) {
    end = null
    term = null
  }
  return { note, end, term }
}

export function toLoan(record, fips) {
  const names = list(record.borrower_names)
  const dates = possibleDates(record)
  return {
    borrower_count: names ? names.length : null,
    condominium_rider_indicator: record.condominium_rider ?? null,
    end_date: dates.end,
    interest_rate_type: record.interest_rate_type ?? null,
    lender_name: record.lender_name ?? null,
    lien_priority_type: record.lien_priority ?? null,
    loan_amount: record.loan_amount ?? null,
    loan_closing_date: null, // not stated separately on a recorded instrument
    loan_identifier: `${fips}:${record.instrumentNumber}`,
    loan_purpose_type: record.loan_purpose ?? null,
    loan_term_months: dates.term,
    mers_mortgage_identification_number: record.mers_min ?? null,
    mortgage_type: record.mortgage_type ?? null,
    note_amount: record.note_amount ?? null,
    note_date: dates.note,
    note_rate_percent: null, // a recorded instrument does not state the note rate
    occupancy: record.occupancy ?? null,
    planned_unit_development_rider_indicator: record.pud_rider ?? null,
    prepayment_penalty_indicator: record.prepayment_penalty_indicator ?? null,
    property_address_as_written: record.property_address ?? null,
    recording_date: /^\d{4}-\d{2}-\d{2}/.exec(record.recordDate)?.[0] ?? null,
    trustee_name: record.trustee_name ?? null,
  }
}

// The `loan` class constraints, checked locally (elephant-cli validates the full group).
const ENUMS = {
  interest_rate_type: ['Fixed', 'Adjustable'],
  lien_priority_type: ['FirstLien', 'SecondLien', 'ThirdLien', 'FourthLien'],
  loan_purpose_type: ['Refinance', 'Purchase', 'MortgageModification', 'Unknown'],
  mortgage_type: [
    'Conventional',
    'Va',
    'UsdaRuralDevelopment',
    'LocalAgency',
    'Fha',
    'PublicAndIndianHousing',
    'StateAgency',
  ],
  occupancy: ['SecondHome', 'PrimaryResidence', 'Investment'],
}
const DATES = ['end_date', 'loan_closing_date', 'note_date', 'recording_date']
const NUMBERS = ['loan_amount', 'note_amount', 'note_rate_percent']
const INTEGERS = ['borrower_count', 'loan_term_months']
const BOOLEANS = [
  'condominium_rider_indicator',
  'planned_unit_development_rider_indicator',
  'prepayment_penalty_indicator',
]

export function validateLoan(loan) {
  const errors = []
  for (const k of loanKeys) if (!(k in loan)) errors.push(`${k}: missing`)
  if (
    typeof loan.loan_identifier !== 'string' ||
    !/^[0-9]{5}:\S(.*\S)?$/.test(loan.loan_identifier)
  )
    errors.push('loan_identifier: must be <5-digit FIPS>:<instrument>')
  const mers = loan.mers_mortgage_identification_number
  if (mers !== null && !(typeof mers === 'string' && /^[0-9]{18}$/.test(mers)))
    errors.push('mers_mortgage_identification_number: 18 digits')
  for (const [k, allowed] of Object.entries(ENUMS)) {
    const v = loan[k]
    if (v !== null && !allowed.includes(v)) errors.push(`${k}: ${String(v)} not allowed`)
  }
  for (const k of DATES) {
    const v = loan[k]
    if (
      v !== null &&
      !(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v)))
    )
      errors.push(`${k}: not a date`)
  }
  for (const k of NUMBERS) {
    const v = loan[k]
    if (
      v !== null &&
      !(
        typeof v === 'number' &&
        isFinite(v) &&
        v >= 0 &&
        Math.abs(Math.round(v * 100) - v * 100) < 1e-6 // whole cents, despite float error
      )
    )
      errors.push(`${k}: not a currency amount`)
  }
  for (const k of INTEGERS)
    if (loan[k] !== null && !Number.isInteger(loan[k])) errors.push(`${k}: not an integer`)
  for (const k of BOOLEANS)
    if (loan[k] !== null && typeof loan[k] !== 'boolean') errors.push(`${k}: not true/false`)
  for (const k of ['lender_name', 'trustee_name', 'property_address_as_written'])
    if (loan[k] !== null && typeof loan[k] !== 'string') errors.push(`${k}: not text`)
  return errors
}

// Share of loans with each key filled.
export function completion(loans) {
  const n = loans.length || 1
  return Object.fromEntries(
    loanKeys.map((k) => [
      k,
      Math.round((loans.filter((l) => l[k] !== null).length / n) * 100) / 100,
    ]),
  )
}

// ---- record ----
// From OCR text to an extraction record: how the two engines combine, which fields are read
// again from the next page, and the record's own field names. The node runs the OCR and
// stores the record; everything that decides a value is here.

const keyFields = ['loan_amount', 'note_date', 'maturity_date']
const mortgageType = {
  FHA: 'Fha',
  VA: 'Va',
  USDA: 'UsdaRuralDevelopment',
  Conventional: 'Conventional',
}
// Fields read again from the following page when the first pages left them blank: the
// property clause, parcel number and riders often continue there. Party names and the MERS
// MIN are defined on the first pages only.
const nextPageFields = [
  'loan_amount',
  'note_amount',
  'note_date',
  'maturity_date',
  'term_months',
  'program',
  'prepayment_penalty',
  'parcel_id',
  'trustee_name',
  'property_address',
  'property_address_line',
  'legal_description',
  'condominium_rider',
  'pud_rider',
  'interest_rate_type',
  'loan_purpose',
  'lien_priority',
  'occupancy',
]

const isBlank = (v) => v === null || v === undefined || (Array.isArray(v) && !v.length)
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const engineOrder = (t) => ['vision', 'livetext', 'tesseract'].filter((e) => t[e] !== undefined)

// A county cover sheet (e-recording receipt, return-to page) carries none of the instrument's
// own wording; the mortgage itself then starts on the next page. It is short; a full page of an
// instrument is not, whatever its wording.
export function isCoverSheet(text) {
  const lines = text.split('\n').filter((l) => l.trim()).length
  return (
    lines < 40 &&
    !/Borrower\W{0,3}\s*(is|a|i)\b|DEFINITIONS|Security Instrument|promissory note|trustor|mortgagor|grantor|"Owner"|"Lender"/i.test(
      text,
    )
  )
}

// Tick boxes: OCR can read a ticked one as empty, so when the engines differ nobody knows.
function pick(name, order, results) {
  const value = (e) => results[e][name]
  const read = order.filter((e) => !isBlank(value(e)))
  if (read.some((e) => !sameValue(value(e), value(read[0])))) return
  return read[0]
}

// Each engine's reading-order text of the first pages -> one reading. Vision first; LiveText
// fills a field only when Vision left it blank. Blank or disagreeing key fields go to review.
export function read(texts) {
  const order = engineOrder(texts)
  const results = Object.fromEntries(order.map((e) => [e, extract(texts[e])]))

  const fields = {}
  const sources = {}
  const review = []
  for (const name of fieldNames) {
    const engine = pick(name, order, results)
    fields[name] = engine ? results[engine][name] : null
    if (engine) sources[name] = engine
  }
  for (const name of keyFields) {
    if (isBlank(fields[name])) review.push('missing ' + name)
    const [a, b] = order.map((e) => results[e][name])
    if (order.length === 2 && !isBlank(a) && !isBlank(b) && !sameValue(a, b))
      review.push('engines disagree on ' + name)
  }
  return { fields: fields, sources, review }
}

// Whether the next page is worth reading: a field it often carries is still blank.
export function needsNextPage(reading) {
  return nextPageFields.some((f) => isBlank(reading.fields[f]))
}

// The reading, with blanks filled from each engine's text of the first pages plus the next.
export function readWithNextPage(reading, texts) {
  const fields = { ...reading.fields }
  const sources = { ...reading.sources }
  const order = engineOrder(texts)
  const results = Object.fromEntries(order.map((e) => [e, extract(texts[e])]))

  for (const f of nextPageFields) {
    const engine = isBlank(fields[f]) ? pick(f, order, results) : undefined
    if (!engine) continue
    fields[f] = results[engine][f]
    sources[f] = engine
  }
  return { fields: fields, sources, review: [...reading.review] }
}

// A parcel number printed on a skipped county cover sheet, Vision first.
export function coverParcel(reading, texts) {
  if (reading.fields.parcel_id) return reading
  for (const engine of engineOrder(texts)) {
    const id = parcelId(texts[engine])
    if (id)
      return {
        fields: { ...reading.fields, parcel_id: id },
        sources: { ...reading.sources, parcel_id: engine },
        review: [...reading.review],
      }
  }
  return reading
}

// The record's fields and checks. `texts` is each engine's text of every page read.
export function finish(reading, recordDate, texts) {
  const f = reading.fields
  const all = Object.values(texts).filter((t) => typeof t === 'string')
  const amount = f.loan_amount
  const term =
    termFromDates(f.note_date, f.maturity_date) ??
    (reading.review.some((r) => r.startsWith('engines disagree on ')) ? null : f.term_months)
  const review = reading.review.filter(
    (r) => !keyFields.some((k) => r === 'missing ' + k && !isBlank(f[k])),
  )
  const fields = {
    loan_amount: amount,
    note_amount: f.note_amount,
    note_date: f.note_date,
    end_date: f.maturity_date,
    term_months: term,
    mortgage_type: f.program ? mortgageType[f.program] : null,
    prepayment_penalty_indicator: f.prepayment_penalty,
    mers_min: f.mers_min,
    parcel_id: f.parcel_id,
    trustee_name: f.trustee_name,
    property_address: f.property_address,
    property_address_line: f.property_address_line,
    legal_description: f.legal_description,
    condominium_rider: f.condominium_rider,
    pud_rider: f.pud_rider,
    interest_rate_type: f.interest_rate_type,
    loan_purpose: f.loan_purpose,
    lien_priority: f.lien_priority,
    occupancy: f.occupancy,
    // Only parties identified by the instrument.
    lender_name: f.lender,
    borrower_names: f.borrowers,
  }
  const checks = checkRecord(
    {
      loan_amount: amount,
      note_date: f.note_date,
      end_date: f.maturity_date,
      term_months: term,
      review,
    },
    all,
    recordDate,
  )
  return { fields, sources: reading.sources, review, checks }
}

// ---------- one document ----------

// One OCR'd page: each engine's reading-order text (orderPage applied by the caller).

// The pages' text per engine, numbered from 1 as the parser expects.
function textsOf(pages) {
  const texts = {}
  for (const engine of ['vision', 'livetext', 'tesseract']) {
    if (!pages.some((p) => typeof p[engine] === 'string' && p[engine].trim())) continue
    texts[engine] = pages.map((p, i) => `=== PAGE ${i + 1} ===\n` + (p[engine] ?? '')).join('\n')
  }
  return texts
}

// How many pages the host should OCR: up to two of the instrument, a cover sheet before them,
// and the page after them, where the property clause often continues.

// The extraction record of one document from its first pages. A short county cover sheet is
// skipped (its parcel number still counts); fields still blank after the first two pages of
// the instrument are read again with the next page.
export function record(pages, recordDate) {
  const cover =
    pages.length > 1 &&
    isCoverSheet(pages[0].vision ?? pages[0].livetext ?? pages[0].tesseract ?? '')
  const start = cover ? 1 : 0
  const first = pages.slice(start, start + 2)
  let reading = read(textsOf(first))
  const used = first.map((_, i) => start + i + 1)
  // The property facts (parcel number, address) often follow on a later page: keep reading the
  // pages already OCR'd while one is still blank.
  const more = []
  for (let n = start + 2; n < pages.length && needsNextPage(reading); n++) {
    more.push(pages[n])
    reading = readWithNextPage(reading, textsOf([...first, ...more]))
    used.push(n + 1)
  }
  if (cover) reading = coverParcel(reading, textsOf([pages[0]]))
  const all = textsOf(used.map((n) => pages[n - 1]))
  const addresses = Object.values(textsOf(pages)).flatMap(collateralAddresses)
  const result = finish(reading, recordDate, all)
  if (result.review.includes('engines disagree on loan_amount')) {
    result.fields.loan_amount = null
    result.fields.note_amount = null
  }
  if (result.checks.amount_words === 'fail') {
    result.fields.loan_amount = null
    result.fields.note_amount = null
  }
  return { ...result, pages: used, addresses }
}

// ---- address-repair ----
// US address rules: split a printed address into its parts.
export const { parseAddress, schemaProblem, REASONS } = (() => {
  // Deterministic US site-address repair for Elephant county data.
  // Same input -> same output, no network, no model. Every address ends as `repaired` or one reason code.

  const enums = {
    street_suffix_type: [
      'Rds',
      'Blvd',
      'Lk',
      'Pike',
      'Ky',
      'Vw',
      'Curv',
      'Psge',
      'Ldg',
      'Mt',
      'Un',
      'Mdw',
      'Via',
      'Cor',
      'Kys',
      'Vl',
      'Pr',
      'Cv',
      'Isle',
      'Lgt',
      'Hbr',
      'Btm',
      'Hl',
      'Mews',
      'Hls',
      'Pnes',
      'Lgts',
      'Strm',
      'Hwy',
      'Trwy',
      'Skwy',
      'Is',
      'Est',
      'Vws',
      'Ave',
      'Exts',
      'Cvs',
      'Row',
      'Rte',
      'Fall',
      'Gtwy',
      'Wls',
      'Clb',
      'Frk',
      'Cpe',
      'Fwy',
      'Knls',
      'Rdg',
      'Jct',
      'Rst',
      'Spgs',
      'Cir',
      'Crst',
      'Expy',
      'Smt',
      'Trfy',
      'Cors',
      'Land',
      'Uns',
      'Jcts',
      'Ways',
      'Trl',
      'Way',
      'Trlr',
      'Aly',
      'Spg',
      'Pkwy',
      'Cmn',
      'Dr',
      'Grns',
      'Oval',
      'Cirs',
      'Pt',
      'Shls',
      'Vly',
      'Hts',
      'Clf',
      'Flt',
      'Mall',
      'Frds',
      'Cyn',
      'Lndg',
      'Mdws',
      'Rd',
      'Xrds',
      'Ter',
      'Prt',
      'Radl',
      'Grvs',
      'Rdgs',
      'Inlt',
      'Trak',
      'Byu',
      'Vlgs',
      'Ctr',
      'Ml',
      'Cts',
      'Arc',
      'Bnd',
      'Riv',
      'Flds',
      'Mtwy',
      'Msn',
      'Shrs',
      'Rue',
      'Crse',
      'Cres',
      'Anx',
      'Drs',
      'Sts',
      'Holw',
      'Vlg',
      'Prts',
      'Sta',
      'Fld',
      'Xrd',
      'Wall',
      'Tpke',
      'Ft',
      'Bg',
      'Knl',
      'Plz',
      'St',
      'Cswy',
      'Bgs',
      'Rnch',
      'Frks',
      'Ln',
      'Mtn',
      'Ctrs',
      'Orch',
      'Iss',
      'Brks',
      'Br',
      'Fls',
      'Trce',
      'Park',
      'Gdns',
      'Rpds',
      'Shl',
      'Lf',
      'Rpd',
      'Lcks',
      'Gln',
      'Pl',
      'Path',
      'Vis',
      'Lks',
      'Run',
      'Frg',
      'Brg',
      'Sqs',
      'Xing',
      'Pln',
      'Glns',
      'Blfs',
      'Plns',
      'Dl',
      'Clfs',
      'Ext',
      'Pass',
      'Gdn',
      'Brk',
      'Grn',
      'Mnr',
      'Cp',
      'Pne',
      'Spur',
      'Opas',
      'Upas',
      'Tunl',
      'Sq',
      'Lck',
      'Ests',
      'Shr',
      'Dm',
      'Mls',
      'Wl',
      'Mnrs',
      'Stra',
      'Frgs',
      'Frst',
      'Flts',
      'Ct',
      'Mtns',
      'Frd',
      'Nck',
      'Ramp',
      'Vlys',
      'Pts',
      'Bch',
      'Loop',
      'Byp',
      'Cmns',
      'Fry',
      'Walk',
      'Hbrs',
      'Dv',
      'Hvn',
      'Blf',
      'Grv',
      'Crk',
    ],
    directional: ['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW'],
    source:
      'https://lexicon.elephant.xyz address class bafkreibrkscqlj2ny5yakwhkmtmjdwwuw6xx35fq4ef5jltvkgzbylti74',
  }
  const ALLOWED_SUFFIX = new Set(enums.street_suffix_type)
  const DIRS = new Set(enums.directional)
  const STATE_CODES =
    'AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC'
  const DIR_WORDS = {
    NORTH: 'N',
    SOUTH: 'S',
    EAST: 'E',
    WEST: 'W',
    NORTHEAST: 'NE',
    NORTHWEST: 'NW',
    SOUTHEAST: 'SE',
    SOUTHWEST: 'SW',
  }

  // USPS Publication 28 street suffixes: common spelling -> standard abbreviation (lexicon casing).
  const SUFFIX_FORMS = {
    Aly: ['ALLEY', 'ALLY', 'ALY'],
    Ave: ['AVENUE', 'AVE', 'AV', 'AVEN', 'AVENU', 'AVN', 'AVNUE'],
    Blvd: ['BOULEVARD', 'BLVD', 'BOUL', 'BOULV'],
    Bnd: ['BEND', 'BND'],
    Cir: ['CIRCLE', 'CIR', 'CIRC', 'CIRCL', 'CRCL', 'CRCLE'],
    Cirs: ['CIRCLES', 'CIRS'],
    Ct: ['COURT', 'CT', 'CRT'],
    Cts: ['COURTS', 'CTS'],
    Cv: ['COVE', 'CV'],
    Cres: ['CRESCENT', 'CRES', 'CRSENT', 'CRSNT'],
    Crk: ['CREEK', 'CRK'],
    Xing: ['CROSSING', 'XING', 'CRSSNG'],
    Dr: ['DRIVE', 'DR', 'DRIV', 'DRV'],
    Drs: ['DRIVES', 'DRS'],
    Expy: ['EXPRESSWAY', 'EXPY', 'EXP', 'EXPR', 'EXPRESS', 'EXPW'],
    Fwy: ['FREEWAY', 'FWY', 'FREEWY', 'FRWAY', 'FRWY'],
    Gln: ['GLEN', 'GLN'],
    Grn: ['GREEN', 'GRN'],
    Grv: ['GROVE', 'GRV', 'GROV'],
    Hbr: ['HARBOR', 'HBR', 'HARB', 'HARBR', 'HRBOR'],
    Hts: ['HEIGHTS', 'HTS', 'HT'],
    Hwy: ['HIGHWAY', 'HWY', 'HIGHWY', 'HIWAY', 'HIWY', 'HWAY'],
    Hl: ['HILL', 'HL'],
    Hls: ['HILLS', 'HLS'],
    Holw: ['HOLLOW', 'HOLW', 'HLLW', 'HOLLOWS', 'HOLWS'],
    Is: ['ISLAND', 'IS', 'ISLND'],
    Jct: ['JUNCTION', 'JCT', 'JCTION', 'JCTN', 'JUNCTN', 'JUNCTON'],
    Knl: ['KNOLL', 'KNL', 'KNOL'],
    Lk: ['LAKE', 'LK'],
    Lks: ['LAKES', 'LKS'],
    Lndg: ['LANDING', 'LNDG', 'LNDNG'],
    Ln: ['LANE', 'LN'],
    Loop: ['LOOP', 'LOOPS'],
    Mall: ['MALL'],
    Mdw: ['MEADOW', 'MDW'],
    Mdws: ['MEADOWS', 'MDWS', 'MEDOWS'],
    Mews: ['MEWS'],
    Ml: ['MILL', 'ML'],
    Mnr: ['MANOR', 'MNR'],
    Oval: ['OVAL', 'OVL'],
    Park: ['PARK', 'PRK'],
    Pkwy: ['PARKWAY', 'PKWY', 'PARKWY', 'PKWAY', 'PKY'],
    Pass: ['PASS'],
    Path: ['PATH', 'PATHS'],
    Pike: ['PIKE', 'PIKES'],
    Pl: ['PLACE', 'PL'],
    Plz: ['PLAZA', 'PLZ', 'PLZA'],
    Pt: ['POINT', 'PT'],
    Pnes: ['PINES', 'PNES'],
    Prt: ['PORT', 'PRT'],
    Rd: ['ROAD', 'RD'],
    Rds: ['ROADS', 'RDS'],
    Rdg: ['RIDGE', 'RDG', 'RDGE'],
    Riv: ['RIVER', 'RIV', 'RVR', 'RIVR'],
    Row: ['ROW'],
    Rue: ['RUE'],
    Run: ['RUN'],
    Shr: ['SHORE', 'SHR', 'SHOAR'],
    Shrs: ['SHORES', 'SHRS', 'SHOARS'],
    Spg: ['SPRING', 'SPG', 'SPNG', 'SPRNG'],
    Spgs: ['SPRINGS', 'SPGS', 'SPNGS', 'SPRNGS'],
    Sq: ['SQUARE', 'SQ', 'SQR', 'SQRE', 'SQU'],
    St: ['STREET', 'ST', 'STRT', 'STR'],
    Sts: ['STREETS', 'STS'],
    Ter: ['TERRACE', 'TER', 'TERR'],
    Trce: ['TRACE', 'TRCE', 'TRACES'],
    Trl: ['TRAIL', 'TRL', 'TRAILS', 'TRLS'],
    Tpke: ['TURNPIKE', 'TPKE', 'TRNPK', 'TURNPK'],
    Vw: ['VIEW', 'VW'],
    Vis: ['VISTA', 'VIS', 'VIST', 'VST', 'VSTA'],
    Vlg: ['VILLAGE', 'VLG', 'VILL', 'VILLAG', 'VILLG', 'VILLIAGE'],
    Vly: ['VALLEY', 'VLY', 'VALLY', 'VLLY'],
    Walk: ['WALK', 'WALKS'],
    Way: ['WAY', 'WY'],
    Ways: ['WAYS'],
    Xrd: ['CROSSROAD', 'XRD'],
    Cswy: ['CAUSEWAY', 'CSWY', 'CAUSWA'],
    Ctr: ['CENTER', 'CTR', 'CEN', 'CENT', 'CENTR', 'CNTER', 'CNTR'],
    Est: ['ESTATE', 'EST'],
    Ests: ['ESTATES', 'ESTS'],
    Fls: ['FALLS', 'FLS'],
    Frst: ['FOREST', 'FRST', 'FORESTS'],
    Gdns: ['GARDENS', 'GDNS', 'GARDNS'],
    Gdn: ['GARDEN', 'GDN', 'GARDN', 'GRDEN', 'GRDN'],
    Isle: ['ISLE', 'ISLES'],
    Cyn: ['CANYON', 'CYN', 'CANYN', 'CNYN'],
    Br: ['BRANCH', 'BR', 'BRNCH'],
    Brg: ['BRIDGE', 'BRG', 'BRDGE'],
    Bch: ['BEACH', 'BCH'],
    Cmn: ['COMMON', 'CMN'],
    Crse: ['COURSE', 'CRSE'],
    Cor: ['CORNER', 'COR'],
    Frk: ['FORK', 'FRK'],
    Byp: ['BYPASS', 'BYP', 'BYPA', 'BYPAS', 'BYPS'],
    Trak: ['TRACK', 'TRAK', 'TRACKS', 'TRK', 'TRKS'],
  }
  const SUFFIX = new Map()
  for (const [abbr, forms] of Object.entries(SUFFIX_FORMS)) {
    if (!ALLOWED_SUFFIX.has(abbr)) continue // only values the lexicon accepts
    for (const f of forms) SUFFIX.set(f, abbr)
  }
  // Two-letter county forms (Mecklenburg NC writes "TORRENCE CHAPEL ESTATES CR", "RIVER CROSSING BV", "WYNFIELD CREEK PY").
  // They are tried only for a text the rules above cannot parse, so no address that parses today changes ("MOCK CR"
  // stays the name MOCK CR), and only as the street's last word, not right after a number, so a county road ("CR 23D",
  // "SMITH CR 12", "OAK ST 140 CR") never reads as one, nor one that repeats the suffix before it ("RIFLEMAN TRL TL").
  const TWO_LETTER_SUFFIX = new Map(
    [
      ['CR', 'Cir'],
      ['BV', 'Blvd'],
      ['PY', 'Pkwy'],
      ['TL', 'Trl'],
    ].filter(([, a]) => ALLOWED_SUFFIX.has(a)),
  )
  const suffixAt = (toks, i, twoLetter) =>
    SUFFIX.has(toks[i]) ||
    (twoLetter &&
      TWO_LETTER_SUFFIX.has(toks[i]) &&
      i === toks.length - 1 &&
      !/^\d+$/.test(toks[i - 1]) &&
      SUFFIX.get(toks[i - 1]) !== TWO_LETTER_SUFFIX.get(toks[i]))
  const suffixOf = (t) => SUFFIX.get(t) ?? TWO_LETTER_SUFFIX.get(t)

  const UNIT_DESIGNATOR =
    /^(APT|APARTMENT|UNIT|STE|SUITE|#|LOT|LT|TRLR|BLDG|RM|ROOM|SPC|SPACE|FL|FLOOR|PH|DEPT)$/
  // A unit value: one or more letter/digit groups joined by '-' or ' ' ("3B", "K-204", "F-100"). No '&', no lists.
  const UNIT_VALUE = /^[A-Z0-9]+(?:[- ][A-Z0-9]+)*$/
  // A unit with no designator, trailing the street: one token with a digit, or a single letter ("1", "202C", "A").
  const TRAILING_UNIT = /^(?=[A-Z0-9-]*\d)[A-Z0-9]+(?:-[A-Z0-9]+)*$|^[A-Z]$/
  const STATE_ZIP = /^([A-Z]{2})(?:\s+(\d{5})(?:-?(\d{4}))?)?$/
  const HOUSE = /^(\d+[A-Z]?|\d+-\d+[A-Z]?|[A-Z]?\d+)$/

  const clean = (s) => s.toUpperCase().replace(/[.]/g, '').replace(/\s+/g, ' ').trim()

  /** Split "CITY, ST 12345" style tails. Returns { street, city, state, zip, zip4 }. */
  function splitLine(text) {
    const parts = clean(text)
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
    const out = {
      street: parts[0] ?? '',
      city: null,
      state: null,
      zip: null,
      zip4: null,
      unit: null,
    }
    // "100 SAMPLE AVE, 219, TESTVILLE 90001": a short numeric segment after the street is a unit.
    if (parts.length >= 3 && /^#?[0-9][0-9A-Z-]{0,5}$/.test(parts[1])) {
      out.unit = parts[1].replace(/^#/, '')
      parts.splice(1, 1)
    }
    if (parts.length < 2) return out
    let last = parts[parts.length - 1]
    // "LOS ANGELES 90046-7612": city and ZIP with no state (a city whose last word is two letters is "CITY ST ZIP").
    const cz = last.match(/^([A-Z][A-Z\s\-']*?)\s+(\d{5})(?:-?(\d{4}))?$/)
    if (cz && !/(^|\s)[A-Z]{2}$/.test(cz[1].trim())) {
      out.city = cz[1].trim()
      out.zip = cz[2]
      out.zip4 = cz[3] && cz[3] !== '0000' ? cz[3] : null
      return out
    }
    // "FUQUAY VARINA NC 27526-3703" (city and state in one segment)
    const m = last.match(/^(.*?)\s*\b([A-Z]{2})(?:\s+(\d{5})(?:-?(\d{4}))?)?$/)
    if (m && STATE_ZIP.test(`${m[2]}${m[3] ? ' ' + m[3] : ''}`)) {
      out.state = m[2]
      out.zip = m[3] ?? null
      out.zip4 = m[4] && m[4] !== '0000' ? m[4] : null
      if (m[1]) out.city = m[1].trim()
      else if (parts.length >= 3) out.city = parts[parts.length - 2]
    } else if (parts.length >= 2) {
      out.city = last
    }
    return out
  }

  /**
   * Parse one address. Returns { status: 'parsed', fields, unitSource } or { status: 'reason', reason }.
   * fields use Elephant lexicon names.
   */
  function parseAddress(text) {
    const r = parseOne(text, false)
    if (r.status !== 'reason' || r.reason !== 'UNPARSEABLE') return r
    const again = parseOne(text, true)
    return again.status === 'parsed' ? again : r
  }

  function parseOne(text, twoLetter) {
    if (!text || !String(text).trim()) return { status: 'reason', reason: 'NO_ADDRESS_TEXT' }
    // Brackets mean a list of addresses ("10 SAMPLE LN(10,12,14,16"): not one address.
    if (/[()]/.test(String(text))) return { status: 'reason', reason: 'UNPARSEABLE' }
    const line = splitLine(String(text))
    // USPS Pub 28 drops apostrophes ("HARRY'S PL" -> "HARRYS PL"); a kept "'S" reads as a directional to the lexicon pattern.
    let toks = line.street
      .replace(/'/g, '')
      .replace(/\bU S\b/g, 'US')
      .split(' ')
      .filter(Boolean)
    if (!toks.length) return { status: 'reason', reason: 'NO_ADDRESS_TEXT' }

    // House number (keep "1/2" with it).
    if (!HOUSE.test(toks[0]) || /^0+$/.test(toks[0]))
      return { status: 'reason', reason: 'NO_HOUSE_NUMBER' }
    let number = toks.shift()
    if (toks[0] && /^\d\/\d$/.test(toks[0])) number += ' ' + toks.shift()

    // Explicit unit: designator + value, or "#K-204", at the end.
    let unit = line.unit,
      unitSource = line.unit ? 'segment' : null
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i]
      if (t.startsWith('#') && t.length > 1) {
        if (unit || i !== toks.length - 1) return { status: 'reason', reason: 'AMBIGUOUS_UNIT' }
        unit = t.slice(1)
        toks = toks.slice(0, i)
        unitSource = 'designator'
        break
      }
      if (UNIT_DESIGNATOR.test(t) && i + 1 < toks.length && i > 0) {
        if (unit || toks.slice(i + 1).some((x) => UNIT_DESIGNATOR.test(x)))
          return { status: 'reason', reason: 'AMBIGUOUS_UNIT' }
        unit = toks
          .slice(i + 1)
          .join(' ')
          .replace(/^#/, '')
        toks = toks.slice(0, i)
        unitSource = 'designator'
        break
      }
    }

    // Pre-directional (only if a name still follows). A spelled-out direction followed directly by the only
    // suffix is the street name itself ("NORTH BLVD W" = name NORTH, suffix Blvd, post W).
    let pre = null
    const d0 = DIR_WORDS[toks[0]] ?? toks[0]
    const dirIsName =
      toks[0] in DIR_WORDS &&
      suffixAt(toks, 1, twoLetter) &&
      !toks.slice(2).some((_, j) => suffixAt(toks, j + 2, twoLetter))
    if (DIRS.has(d0) && toks.length >= 2 && !dirIsName) {
      pre = d0
      toks.shift()
    }

    // Numbered routes ("US HIGHWAY 27", "STATE ROAD 50", "FM 1826"): the whole thing is the name.
    // A state's own route ("NC HWY 210", "SC HIGHWAY 72") is a numbered route too, not street NC + unit 210.
    const ROUTE = new RegExp(
      '^((US|STATE|COUNTY|SR|CR|FM|RM|RR|I|INTERSTATE|OLD|' +
        STATE_CODES +
        ') )*(HIGHWAY|HWY|ROAD|RD|ROUTE|RTE|FM|SR|CR)\\s+\\d+[A-Z]?$',
    )
    const lastTok = DIR_WORDS[toks[toks.length - 1]] ?? toks[toks.length - 1]
    const routeToks = toks.length >= 2 && DIRS.has(lastTok) ? toks.slice(0, -1) : toks
    const isRoute = ROUTE.test(routeToks.join(' '))

    // Rightmost suffix with a name before it.
    let sIdx = -1
    if (!isRoute)
      for (let i = toks.length - 1; i >= 1; i--)
        if (suffixAt(toks, i, twoLetter)) {
          sIdx = i
          break
        }
    let suffix = null,
      post = null,
      nameToks = toks
    if (sIdx >= 1) {
      suffix = suffixOf(toks[sIdx])
      nameToks = toks.slice(0, sIdx)
      let rest = toks.slice(sIdx + 1)
      const r0 = DIR_WORDS[rest[0]] ?? rest[0]
      if (rest.length && DIRS.has(r0)) {
        post = r0
        rest = rest.slice(1)
      }
      // City repeated after the street ("100 SAMPLE DR TESTVILLE, TESTVILLE") or a designator with no value ("APT").
      if (rest.length && line.city && rest.join(' ') === line.city) rest = []
      if (rest.length === 1 && UNIT_DESIGNATOR.test(rest[0]))
        return { status: 'reason', reason: 'MISSING_UNIT' }
      if (rest.length && !unit) {
        // Anything else after the street must look like a unit; "& 41 SAMPLE W", "CR 23D", "- CR 23A N" do not.
        if (rest.length !== 1 || !TRAILING_UNIT.test(rest[0]))
          return { status: 'reason', reason: 'UNPARSEABLE' }
        unit = rest[0]
        unitSource = 'trailing'
      } else if (rest.length && rest.join(' ') !== unit)
        return { status: 'reason', reason: 'UNPARSEABLE' }
    } else {
      // No suffix: "BROADWAY", "US HIGHWAY 27 N". A trailing directional is post-directional.
      const last = DIR_WORDS[toks[toks.length - 1]] ?? toks[toks.length - 1]
      if (toks.length >= 2 && DIRS.has(last)) {
        post = last
        nameToks = toks.slice(0, -1)
      }
    }
    if (!nameToks.length) return { status: 'reason', reason: 'UNPARSEABLE' }
    // Two units or a unit list ("APT 109 & 111", "LOT 2&3") is not one address.
    if (unit != null && !UNIT_VALUE.test(unit)) return { status: 'reason', reason: 'UNPARSEABLE' }
    const name = nameToks.join(' ')

    const fields = {
      street_number: number,
      street_pre_directional_text: pre,
      street_name: name,
      street_suffix_type: suffix,
      street_post_directional_text: post,
      unit_identifier: unit,
      city_name: line.city,
      state_code: line.state,
      postal_code: line.zip,
      plus_four_postal_code: line.zip4,
    }
    const bad = schemaProblem(fields)
    if (bad) return { status: 'reason', reason: 'SCHEMA_PATTERN_FAIL', detail: bad }
    return { status: 'parsed', fields, unitSource }
  }

  /** Checks the lexicon patterns that the parser can break. Returns the failing field or null. */
  function schemaProblem(f) {
    if (/\b(E|N|NE|NW|S|SE|SW|W)\b/.test(f.street_name)) return 'street_name'
    if (f.city_name && !/^[A-Z\s\-']+$/.test(f.city_name)) return 'city_name'
    if (f.state_code && !/^[A-Z]{2}$/.test(f.state_code)) return 'state_code'
    if (f.postal_code && !/^\d{5}$/.test(f.postal_code)) return 'postal_code'
    if (f.plus_four_postal_code && !/^\d{4}$/.test(f.plus_four_postal_code))
      return 'plus_four_postal_code'
    return null
  }

  const REASONS = [
    'NO_ADDRESS_TEXT',
    'NO_HOUSE_NUMBER',
    'UNPARSEABLE',
    'SCHEMA_PATTERN_FAIL',
    'NO_PARCEL_MATCH',
    'MULTIPLE_PARCEL_MATCH',
    'UNIT_REQUIRED_NOT_FOUND',
  ]
  return { parseAddress, schemaProblem, REASONS }
})()

// ---- address ----
// The address a mortgage prints -> the lexicon's `normalized_address`.
//
// Since lexicon #238 a Mortgage group must link each loan to a normalized_address, and free text is
// no longer accepted. The parts come from the address rules above. What a mortgage adds is the
// way its form prints an address: the state spelled out, and often no comma after the street.

const STATES = {
  AL: 'ALABAMA',
  AK: 'ALASKA',
  AZ: 'ARIZONA',
  AR: 'ARKANSAS',
  CA: 'CALIFORNIA',
  CO: 'COLORADO',
  CT: 'CONNECTICUT',
  DE: 'DELAWARE',
  DC: 'DISTRICT OF COLUMBIA',
  FL: 'FLORIDA',
  GA: 'GEORGIA',
  HI: 'HAWAII',
  ID: 'IDAHO',
  IL: 'ILLINOIS',
  IN: 'INDIANA',
  IA: 'IOWA',
  KS: 'KANSAS',
  KY: 'KENTUCKY',
  LA: 'LOUISIANA',
  ME: 'MAINE',
  MD: 'MARYLAND',
  MA: 'MASSACHUSETTS',
  MI: 'MICHIGAN',
  MN: 'MINNESOTA',
  MS: 'MISSISSIPPI',
  MO: 'MISSOURI',
  MT: 'MONTANA',
  NE: 'NEBRASKA',
  NV: 'NEVADA',
  NH: 'NEW HAMPSHIRE',
  NJ: 'NEW JERSEY',
  NM: 'NEW MEXICO',
  NY: 'NEW YORK',
  NC: 'NORTH CAROLINA',
  ND: 'NORTH DAKOTA',
  OH: 'OHIO',
  OK: 'OKLAHOMA',
  OR: 'OREGON',
  PA: 'PENNSYLVANIA',
  RI: 'RHODE ISLAND',
  SC: 'SOUTH CAROLINA',
  SD: 'SOUTH DAKOTA',
  TN: 'TENNESSEE',
  TX: 'TEXAS',
  UT: 'UTAH',
  VT: 'VERMONT',
  VA: 'VIRGINIA',
  WA: 'WASHINGTON',
  WV: 'WEST VIRGINIA',
  WI: 'WISCONSIN',
  WY: 'WYOMING',
}
// Suffixes that end a street far more often than they start a city's name ("Lake", "Port", "Park").
const PLAIN_SUFFIX = new Set(['Ave', 'Blvd', 'Cir', 'Ct', 'Dr', 'Ln', 'Pkwy', 'Pl', 'Rd', 'St'])

const parseLine = (text) => parseAddress(text)

// A county's name as the lexicon lists it, from its short name ("san-diego-ca", "duval").
export function countyName(county, state) {
  return county
    .replace(new RegExp(`-${state}$`, 'i'), '')
    .split('-')
    .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase())
    .join(' ')
    .replace(/^St /, 'St. ')
}

// "100 TEST RD TAMPA" with nothing between the street and the city. Every place where a street could
// end is tried with the address rules. More than one that works is a guess ("TEST RD WEST PALM
// BEACH"), unless only one ends in a plain suffix ("TEST RD LAKE WORTH"): no address is better than
// a wrong one, which would tie the loan to another property.
function splitCity(text, tail) {
  const words = text.split(' ')
  const found = []
  for (let i = 2; i < words.length; i++) {
    const city = words.slice(i).join(' ')
    if (!/^[A-Z][A-Z '-]*$/.test(city)) continue
    const parsed = parseLine(`${words.slice(0, i).join(' ')}, ${city}, ${tail}`)
    if (parsed.status === 'parsed' && parsed.fields.street_suffix_type) found.push(parsed)
  }
  if (found.length === 1) return found[0]
  const plain = found.filter((p) => PLAIN_SUFFIX.has(p.fields.street_suffix_type))
  return plain.length === 1 ? plain[0] : null
}

// `text` is the property address as the document prints it; `state` and `county` are where the loan
// was recorded. The handler separately verifies the collateral jurisdiction.
export function normalizeAddress(text, state, county) {
  const code = state.toUpperCase()
  let line = text
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/_+/g, ',') // a blank line of the form, which OCR reads as underscores, ends a part
    .replace(/\s+/g, ' ')
    .replace(/(?:\s*,\s*)+/g, ', ')
    .replace(/^[ ,]+|[ ,]+$/g, '')
  if (/^\d+(?:N[EW]?|S[EW]?|E|W) /.test(line)) return { reason: 'HOUSE_NUMBER_UNCLEAR' }
  if (
    /\b(?:UNKNOWN|UNASSIGNED|VACANT|UNAVAILABLE|TBD|NONE|NO ADDRESS|NOT ASSIGNED|UNDETERMINED)\b/.test(
      line,
    )
  )
    return { reason: 'PLACEHOLDER' }
  // The recording state at the end, spelled out or as its code, always as ", FL 33602". The bare
  // code needs a comma or a ZIP code beside it: "1 OAK CT" ends in a court, not in Connecticut.
  const end = new RegExp(
    `[\\s,]+(?:${STATES[code] ?? code}|${code}(?=[\\s,]+\\d{5})|(?<=,\\s)${code})(?:[\\s,]+(\\d{5}(?:-?\\d{4})?))?$`,
  ).exec(line)
  if (
    !end &&
    Object.values(STATES).some((name) => new RegExp(`[\\s,]${name}[\\s,]+\\d{5}`).test(line))
  )
    return { reason: 'OTHER_STATE' }
  const tail = end ? [code, end[1]].filter(Boolean).join(' ') : ''
  // The address rules read the first part as the street and drop what lies between it and the city.
  // A unit there ("2 SAMPLE WAY, UNIT 4, TAMPA") belongs to the street; anything else is not lost
  // silently, since a missing unit is another property.
  const body = (end ? line.slice(0, end.index) : line).replace(
    /, (?=(?:APT|APARTMENT|UNIT|STE|SUITE|LOT|#) ?[A-Z0-9-]+(?:,|$))/,
    ' ',
  )
  const parts = body.split(', ')
  const between = parts.slice(1, end || !/^[A-Z]{2}(?: \d{5}.*)?$/.test(parts.at(-1)) ? -1 : -2)
  if (between.length > 1 || between.some((part) => !/^#?\d[0-9A-Z-]{0,5}$/.test(part)))
    return { reason: 'EXTRA_PART' }
  let parsed = parseLine(tail ? `${body}, ${tail}` : body)
  if (tail && !body.includes(',') && !(parsed.status === 'parsed' && parsed.fields.city_name))
    parsed = splitCity(body, tail) ?? { status: 'reason', reason: 'CITY_NOT_SEPARATE' }
  if (parsed.status !== 'parsed') return { reason: parsed.reason ?? 'UNPARSEABLE' }
  const f = parsed.fields
  if (f.state_code !== code) return { reason: 'OTHER_STATE' }
  if (!f.postal_code && /^\d{5}(-\d{4})?$/.test(f.unit_identifier ?? ''))
    return { reason: 'ZIP_READ_AS_UNIT' }
  // A street alone would be one address for every town that has it.
  if (
    /^\d+-\d+/.test(f.street_number) ||
    /\b(?:AND|OR)\s+\d/.test(f.street_name) ||
    /^(?:NC|NORTH CAROLINA|MECKLENBURG(?: COUNTY)?|PO BOX|BOX|LOT|PARCEL|PENDING|NA|N A)$/.test(
      f.street_name,
    ) ||
    /^(?:0+|99999)$/.test(f.postal_code ?? '') ||
    !/[A-Z]/.test(f.street_name) ||
    /^(?:PO BOX|POST OFFICE BOX|GENERAL DELIVERY|NOT AVAILABLE|NOT APPLICABLE|UNNAMED)\b/.test(
      f.street_name,
    ) ||
    /[&;/]/.test(f.street_name) ||
    /\b(?:UNIT|SUITE|APT|APARTMENT|STE)\b|#/.test(f.street_name) ||
    (f.unit_identifier && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(f.unit_identifier))
  )
    return { reason: 'UNCLEAR_STREET_OR_UNIT' }
  if (!f.city_name || /^(?:NC|NORTH CAROLINA|MECKLENBURG(?: COUNTY)?)$/.test(f.city_name))
    return { reason: 'NO_CITY' }
  if (/\b(?:APT|APARTMENT|UNIT|SUITE|STE)\b|#/.test(body) && !f.unit_identifier)
    return { reason: 'MISSING_UNIT' }
  // The same fields, always all of them, as the county's address: the CID depends on them.
  return {
    address: {
      street_number: f.street_number,
      street_name: f.street_name,
      street_suffix_type: f.street_suffix_type,
      street_pre_directional_text: f.street_pre_directional_text,
      street_post_directional_text: f.street_post_directional_text,
      unit_identifier: f.unit_identifier,
      city_name: f.city_name,
      state_code: f.state_code,
      postal_code: f.postal_code,
      plus_four_postal_code: f.plus_four_postal_code,
      municipality_name: null,
      route_number: null,
      country_code: 'US',
      county_name: countyName(county, state),
    },
  }
}

// ---- transform ----
// Only recorded collateral is eligible. A seed cannot establish a parcel or address for a loan.
const ORG =
  /\b(?:LLC|L\.L\.C|INC|TRUST|CORP|CORPORATION|COMPANY|LP|LLP|LTD|BANK|ASSOCIATION|HOLDINGS|PROPERTIES|INVESTMENTS?|PARTNERS|FUND|CHURCH|MINISTRIES)\b/i
const ROLE = /\b(?:TRUSTEE|TR|ET UX|ET VIR)\b\.?/gi
const SUFFIXES = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }
// The person name patterns allow a capital only at the start of each word part
// ("Mcconnell", not "McConnell"; "Smith-Jones", "O'Sample").
const capitalize = (w) =>
  w.toLowerCase().replace(/(^|[-' ])([a-z])/g, (_, sep, c) => sep + c.toUpperCase())
const PERSON_NAME = /^[A-Z][a-z]*(?:[ \-',.][A-Za-z][a-z]*)*$/

// A borrower name as printed -> a person's name parts, or null when it is not clearly one.
export function personName(name, grantors = []) {
  const words = name
    .replace(ROLE, ' ')
    .replace(/[^A-Za-z\-' ]/g, ' ')
    .split(/\s+/)
    // OCR leaves stray marks at a word's edges ("JOHN' SMITH"): a name never starts or ends
    // with an apostrophe or hyphen.
    .map((w) => w.replace(/^['-]+|['-]+$/g, ''))
    .filter(Boolean)
  const last = words.at(-1)?.toUpperCase()
  const suffix = last && SUFFIXES[last] ? SUFFIXES[last] : null
  if (suffix) words.pop()
  if (words.length < 2) return null
  // The clerk writes the last name first: "SAMPLE TEST JOHN ALAN" tells that John Alan Sample Test
  // has two last names. Without the same name in the clerk's record, the last word is the last name.
  const upper = words.map((w) => w.toUpperCase())
  const listed = grantors.map((g) =>
    g
      .toUpperCase()
      .replace(/[^A-Z' -]/g, ' ')
      .trim()
      .replace(/\s+/g, ' '),
  )
  const split = upper.findIndex(
    (_, k) => k > 0 && listed.includes([...upper.slice(k), ...upper.slice(0, k)].join(' ')),
  )
  const from = split > 0 ? split : words.length - 1
  const first = capitalize(words[0])
  const lastName = capitalize(words.slice(from).join(' '))
  const middle = from > 1 ? capitalize(words.slice(1, from).join(' ')) : null
  if (!PERSON_NAME.test(first) || !PERSON_NAME.test(lastName)) return null
  if (middle && !/^[A-Z][a-zA-Z\s\-',.]*$/.test(middle)) return null
  return { first_name: first, middle_name: middle, last_name: lastName, suffix_name: suffix }
}

export const config = { timeoutMs: 300000 }

const MERS = /^MERS\b|MORTGAGE ELECTRONIC REG/i

// "Texas Bank and Trust Company" and the clerk's "TEXAS BANK & TRUST CO" are one company.
function companyKey(name) {
  if (MERS.test(name)) return 'MERS'
  return name
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/\b([A-Z])\.(?=[A-Z]\b|\s|$)/g, '$1')
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\bCO\b/g, 'COMPANY')
    .replace(/\s+/g, '')
}

// A parcel needs a printed label and agreement across the available OCR readings.
function printedParcel(texts) {
  const ids = new Map()
  let complete = true
  for (const text of texts) {
    let found = false
    const lines = text.split('\n')
    for (const [i, line] of lines.entries()) {
      if (!PARCEL_LABELS.some((label) => label.test(line))) continue
      const next = lines[i + 1] ?? ''
      const id = parcelId(line + '\n' + next)
      if (!id) continue
      const printed = parcelId(line) ? line : next
      if (/\d\s*(?:,|;|&|and|\/)\s*\d[.\d-]{3,}/i.test(printed))
        throw new InvalidEvidence('CONFLICTING_PARCELS')
      found = true
      ids.set(id.replace(/[-.]/g, ''), id)
    }
    if (!found) complete = false
  }
  if (ids.size > 1) throw new InvalidEvidence('CONFLICTING_PARCELS')
  return complete && ids.size === 1 ? [...ids.values()][0] : null
}

const engineTexts = (pages) =>
  ['vision', 'livetext', 'tesseract']
    .filter((engine) => pages.every((page) => typeof page[engine] === 'string'))
    .map((engine) => pages.map((page) => page[engine]).join('\n'))

// 'Example Trustee Services, LLC, 1 Test St, City, VA 20000 (herein "Trustee")': the address stands
// between the name and its role.
function printedTrustee(pages) {
  for (const text of engineTexts(pages.slice(0, 2))) {
    const m =
      /\(herein\s*["“]Borrower["”]\),\s*([A-Z][^()\d]{4,80}?),\s+\d[^()]{8,120}\(\s*herein\s*["“]Trustee/.exec(
        text.replace(/\s+/g, ' '),
      )
    if (m) return m[1].trim()
  }
  return null
}

// Only attached rider language visible in the allowed OCR window can supplement the form.
function applyRiders(fields, pages) {
  const riders = pages
    .slice(3)
    .map((page) => page.vision || page.tesseract || page.livetext || '')
    .join(' ')
    .replace(/\s+/g, ' ')
  if (/\bthis (?:fixed\s*\/\s*)?adjustable rate rider is made\b/i.test(riders))
    fields.interest_rate_type = 'Adjustable'
  if (/\bthis (?:planned unit development|PUD) rider is made\b/i.test(riders))
    fields.pud_rider = true
  if (/\bthis condominium rider is made\b/i.test(riders)) fields.condominium_rider = true
  if (/\bthis second home rider is made\b/i.test(riders)) fields.occupancy = 'SecondHome'
  else if (
    /\bthis (?:1-4 family|investment property) rider is made\b/i.test(riders) &&
    /occupancy.{0,80}deleted/i.test(riders)
  )
    fields.occupancy = 'Investment'
}

function readLoan({ readCaptureBytes, ocr }, fips, loan) {
  const bytes = readCaptureBytes(loan.document)
  if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new InvalidEvidence('INVALID_MORTGAGE_PDF')
  const pages = ocr(bytes, { engines: true, pages: 4 })
  if (!Array.isArray(pages) || pages.length > 4) throw Error('Expected OCR of pages 1–4 only')
  if (!pages.length) throw new InvalidEvidence('EMPTY_MORTGAGE_PDF')
  verifyInstrument(pages, loan)
  const { fields, addresses } = record(pages, loan.recordDate)
  const readings = Object.values(textsOf(pages))
  const parcel = printedParcel(readings)
  fields.trustee_name ??= printedTrustee(pages)
  applyRiders(fields, pages)
  if (!addresses.length) throw new InvalidEvidence('MISSING_PROPERTY_ADDRESS')
  const results = addresses.map(({ line }) => normalizeAddress(line, loan.state, loan.county))
  // A reading that the address rules reject is ignored when another reading gives a valid
  // address ("2 SAMPLE WAY, TESTVILLE [CLTY], NC 28202" beside "2 SAMPLE WAY, TESTVILLE, NC
  // 28202"). No valid reading, or valid readings that differ, is refused.
  const valid = results.findIndex((r) => r.address)
  const address = results[valid]?.address
  if (!address || results.some((r) => r.address && !sameValue(address, r.address)))
    throw new InvalidEvidence('INVALID_OR_CONFLICTING_PROPERTY_ADDRESS')
  const condo =
    fields.condominium_rider === true ||
    Object.values(textsOf(pages)).some((text) =>
      /\b(?:unit\s+(?!and\s+all\s+Borrower|in\s+a\s+condominium\s+or\s+a\s+planned\s+unit\s+development|development\b)(?:no\.?\s*)?[A-Z0-9-]+[^.;]{0,150}condominiums?|condominiums?\s+unit)\b/i.test(
        text,
      ),
    )
  if (condo && !address.unit_identifier) throw new InvalidEvidence('MISSING_CONDOMINIUM_UNIT')
  for (const text of Object.values(textsOf(pages))) {
    for (const m of text.matchAll(
      /\b(?:condominium\s+unit|unit(?=\s+(?:no\.?\s*)?[\w-]+,?\s+(?:of|in)\b[^.;]{0,100}\bcondominium))\s+(?:no\.?\s*)?#?([A-Z0-9-]+)\b/gi,
    )) {
      if (m[1].toUpperCase() !== address.unit_identifier) throw new InvalidEvidence('CONFLICTING_CONDOMINIUM_UNIT')
    }
  }
  if (
    !Number.isFinite(fields.loan_amount) ||
    fields.loan_amount <= 0 ||
    readings.some((text) =>
      /\b(?:line of credit|credit line|revolving credit|maximum principal|credit limit)\b/i.test(
        text.replace(/\s+/g, ' '),
      ),
    )
  )
    throw new InvalidEvidence('MISSING_OR_CONFLICTING_PRINCIPAL')
  const rec = { ...loan, ...fields, property_address: addresses[valid].written }
  const entity = toLoan(rec, fips)
  const errors = validateLoan(entity)
  if (errors.length) throw new InvalidEvidence('INVALID_LOAN_FIELDS')
  return { loan, entity, address, rec, parcel }
}

async function writeLoan({ input, writeJson, writeRelationship }, { loan, entity, address, rec, parcel }) {
  const k = 1
  const loanName = 'loan_' + k
  const addressName = 'normalized_address_' + k
  await writeJson(loanName, entity)
  await writeJson(addressName, address)
  await writeRelationship({
    type: 'loan_has_address',
    name: 'loan_has_address_' + k,
    from: loanName,
    to: addressName,
  })
  async function linkSource(entity, from, id) {
    await writeRelationship({
      type: entity + '_has_source_http_request',
      name: 'rel_' + from + '_' + id,
      from,
      to: 'source_http_request_' + id,
    })
  }
  for (const [id, source] of Object.entries(loan.sources)) {
    const from = 'source_http_request_' + id
    await writeJson(from, source.request)
    await linkSource('loan', loanName, id)
    const to = input.capture_documents?.[source.name]
    if (to)
      await writeRelationship({
        type: 'source_http_request_has_source_document',
        name: 'rel_document_' + id,
        from,
        to,
      })
  }
  await linkSource('normalized_address', addressName, 'pdf')
  const deed = 'deed_' + k
  await writeJson(deed, {
    deed_type: loan.docType === 'MORTGAGE' ? 'Mortgage' : 'Deed of Trust',
    instrument_number: loan.instrumentNumber,
    ...(loan.book && loan.page ? { book: loan.book, page: loan.page } : {}),
  })
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  await link('loan_has_deed', loanName, deed)
  await linkSource('deed', deed, 'index')
  if (parcel) {
    const key = 'parcel_' + k
    await writeJson(key, { parcel_identifier: parcel })
    await link('parcel_has_loan', key, loanName)
    await linkSource('parcel', key, 'pdf')
  }
  const companies = new Map()
  async function company(name) {
    const key = companyKey(name)
    if (!key || companies.has(key)) return
    const entity = 'company_' + k + '_' + (companies.size + 1)
    companies.set(key, entity)
    await writeJson(entity, { name: name.trim(), sunbiz_document_number: null })
    await link('company_has_loan', entity, loanName)
    await linkSource('company', entity, 'pdf')
    if (loan.grantors.some((p) => companyKey(p) === key))
      await linkSource('company', entity, 'index')
  }
  const words = (name) =>
    name
      .toUpperCase()
      .split(/[^A-Z0-9'-]+/)
      .filter(Boolean)
      .sort()
      .join(' ')
  let b = 0
  for (const raw of rec.borrower_names ?? []) {
    if (ORG.test(raw)) {
      await company(raw)
      continue
    }
    const person = personName(raw, loan.grantors)
    if (!person) continue
    const entity = 'person_' + k + '_' + ++b
    await writeJson(entity, {
      ...person,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    })
    await link('person_has_loan', entity, loanName)
    await linkSource('person', entity, 'pdf')
    if (loan.grantors.some((g) => words(g) === words(raw)))
      await linkSource('person', entity, 'index')
  }
}

// Read only the labelled fields on the register's single-document detail page.
export function readRecord(text) {
  const $ = load(text)
  const value = (label) => {
    const field = $('span.SearchDetailLabel').filter((_, el) => $(el).text().trim() === label)
    if (field.length > 1) throw new InvalidEvidence('AMBIGUOUS_RECORD_DETAIL')
    return field.closest('th').next('td').text().replace(/\s+/g, ' ').trim()
  }
  const instrumentNumber = value('Instrument #:')
  const displayed = $('[id$="_txtInstrumentNo"]')
  const recordDate = parseDate(value('Date Filed:'))
  const docType = value('Document Type:').toUpperCase()
  const book = value('Book:')
  const page = value('Page:')
  if (
    !/^\d{10}$/.test(instrumentNumber) ||
    displayed.length !== 1 || displayed.text().trim() !== instrumentNumber ||
    !recordDate || !['DEED OF TRUST', 'MORTGAGE'].includes(docType) ||
    [book, page].some((v) => v && !/^\d+$/.test(v))
  ) throw new InvalidEvidence('INVALID_RECORD_DETAIL')
  const grantors = $('[id$="_lblGrantorLastName"]').toArray().map((last) =>
    [$(last).text(), $(last).closest('tr').find('[id$="_lblGrantorFirstName"]').text()]
      .map((part) => part.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join(' '),
  ).filter(Boolean)
  return { instrumentNumber, book, page, recordDate, docType, grantors }
}

// Only first-page recording marks identify this copy. References to another deed
// in the property description cannot supply its book, page or instrument number.
function verifyInstrument(pages, loan) {
  const texts = Object.values(textsOf(pages))
  const title =
    loan.docType === 'MORTGAGE'
      ? /(?:^|\n)\s*(?:[A-Z-]+\s+){0,4}MORTGAGE\s*(?:\n|$)|\bTHIS MORTGAGE\b/i
      : /\bDEED\s+OF\s+TRUST\b/i
  if (
    !texts.some((s) => title.test(s)) ||
    texts.some((s) =>
      /\b(?:assignment|satisfaction|release|cancellation|modification)\s+of\s+(?:a\s+)?(?:mortgage|deed of trust)\b/i.test(
        s.slice(0, 1400),
      ),
    )
  )
    throw new InvalidEvidence('WRONG_INSTRUMENT_TYPE')

  let county = false
  for (const text of texts) {
    const location = text
      .replace(/[[(](?:Type|Name) of Recording Jurisdiction[\])]/gi, ' ')
      .replace(/\s+/g, ' ')
    for (const m of location.matchAll(
      /\b(?:property|premises|land)\b[^.;]{0,160}?\b(?:county\s+(?:of\s+)?(mecklenburg)\b|county\s+of\s+([a-z]+)|([a-z]+)\s+county\b(?!\s+(?:of|mecklenburg)\b))/gi,
    )) {
      if ((m[1] || m[2] || m[3]).toLowerCase() === 'mecklenburg') county = true
      else if (/\b(?:located|situated|lying|being)\b/i.test(m[0]))
        throw new InvalidEvidence('CONFLICTING_PROPERTY_JURISDICTION')
    }
  }
  if (!county) throw new InvalidEvidence('MISSING_PROPERTY_JURISDICTION')

  const digits = (v) => v.replace(/^0+(?=\d)/, '')
  let matched = false
  for (const first of Object.values(pages[0] ?? {})) {
    if (typeof first !== 'string') continue
    const stamp = first
      .slice(0, 1200)
      .split(
        /\b(?:previously recorded|prior deed|legal description|being the same property|reference is made|definitions)\b/i,
      )[0]
      .replace(/\s+/g, ' ')
    if (!/\b(?:register of deeds|recorded|filed for registration|recording date)\b/i.test(stamp))
      continue
    for (const m of stamp.matchAll(
      /\b(?:RECORDED|FILED|RECORDING DATE)(?:\s+(?:ON|AT|FOR REGISTRATION))?[:\s]*(\d{1,2}\/\d{1,2}\/\d{4})\b/gi,
    )) {
      if (parseDate(m[1]) !== loan.recordDate) throw new InvalidEvidence('RECORDING_DATE_MISMATCH')
    }
    for (const m of stamp.matchAll(/\bB(?:OOK|K)?[.:# ]*(\d+)[, /-]*P(?:AGE|G)?[.:# ]*(\d+)\b/gi)) {
      if (
        (loan.book && digits(m[1]) !== digits(loan.book)) ||
        (loan.page && digits(m[2]) !== digits(loan.page))
      )
        throw new InvalidEvidence('BOOK_PAGE_MISMATCH')
      if (loan.book && loan.page) matched = true
    }
    for (const m of stamp.matchAll(
      /\b(?:INSTRUMENT|INST|DOC(?:UMENT)?)\s*(?:NO\.?|NUMBER|#|:)\s*[:#]?\s*(\d[\d-]{3,})\b/gi,
    )) {
      if (digits(m[1].replace(/-/g, '')) !== digits(loan.instrumentNumber))
        throw new InvalidEvidence('INSTRUMENT_NUMBER_MISMATCH')
      matched = true
    }
  }
  if (!matched) throw new InvalidEvidence('MISSING_RECORDING_STAMP')
}

export async function handler(helpers) {
  const { input, readCapture, reject } = helpers
  const captures = input.captures?.captures ?? []
  if (!Array.isArray(captures)) return reject('INVALID_MORTGAGE_CAPTURES')
  const index = captures.find((c) => c?.name === 'index-record')
  const pdf = captures.find((c) => c?.type === 'pdf')
  const globalId = /^document-([a-z]{3}\d{10})$/.exec(pdf?.name ?? '')?.[1].toUpperCase()
  const query = index?.request?.multiValueQueryString
  const random = pdf?.request?.multiValueQueryString?.r
  if (
    input.source_http_request ||
    input.address ||
    input.parcel ||
    captures.length !== 2 ||
    !globalId ||
    index?.type !== 'html' ||
    index.request?.method !== 'GET' ||
    index.request.url !== 'https://meckrod.manatron.com/RealEstate/SearchDetail.aspx' ||
    [index.request, pdf.request].some(
      (req) =>
        !req ||
        Object.keys(req).some((key) => !['method', 'url', 'multiValueQueryString'].includes(key)),
    ) ||
    (query && Object.keys(query).length !== 0) ||
    pdf.request?.method !== 'GET' ||
    pdf.request.url !== 'https://meckrod.manatron.com/Controls/printHelper.aspx' ||
    !Array.isArray(random) ||
    random.length !== 1 ||
    !/^0(?:\.\d+)?(?:e-\d+)?$|^[1-9](?:\.\d+)?e-\d+$/.test(random[0]) ||
    Object.keys(pdf.request.multiValueQueryString).length !== 1
  )
    return reject('INVALID_MORTGAGE_CAPTURES')
  const detail = await readCapture(index.name)
  let validated
  try {
    const record = readRecord(detail)
    if (input.captures.request_identifier !== 'mecklenburg-or:' + record.instrumentNumber)
      return reject('RECORD_IDENTIFIER_MISMATCH')
    validated = readLoan(helpers, '37119', {
      ...record,
      county: 'mecklenburg',
      state: 'NC',
      document: pdf.name,
      sources: { index, pdf },
    })
  } catch (error) {
    if (error instanceof InvalidEvidence) return reject(error.reason)
    throw error
  }
  await writeLoan(helpers, validated)
}
