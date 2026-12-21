// Cobb Mortgage. Only the clerk's single-record detail page and original scanned images are evidence.
import { load } from 'cheerio'

// Only evidence checks construct this error. Capture, OCR and runtime failures propagate.
class EvidenceError extends Error {
  constructor(reason) {
    super(reason)
    this.reason = reason
  }
}

// ---- parser ----
// Read explicit terms and parties from security-deed OCR. Missing terms stay null.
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
  const month = MONTHS.findIndex(
    (m) => m === word || m.slice(0, 3) === word || (m === 'SEPTEMBER' && word === 'SEPT'),
  )
  const [day, year] = [Number(m[2]), Number(m[3])]
  // Check calendar validity with the same round trip used for numeric dates.
  if (month < 0 || day < 1 || day > 31 || year < 1900 || year > 2100) return null
  return parseDate(month + 1 + '/' + day + '/' + year)
}

const deaccent = (s) => s.normalize('NFKD').replace(/\p{M}/gu, '')

// Remove only complete watermark phrases, never similar-looking words in a name.
const unstamped = (text) =>
  text.replace(/\b(?:Unofficial|Uncertified)[ \t]+(?:Document|Copy)\b/gi, ' ')
const stripWatermark = (text) => unstamped(text).replace(/\s+/g, ' ').trim()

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
  String.raw`\bA\s?K\s?A\b.*?(?=\bAND\b|$)`,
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
    .map((p) => cleanName(p).replace(/^AND\s+/, ''))
    .filter(
      (p) =>
        p &&
        p.length > 2 &&
        p.includes(' ') && // one word is a city or a stray word, not a person or company
        !['A', 'AN', 'THE'].includes(p) &&
        !/\bLIABILITY\b|^AN? [A-Z]+ (?:LIMIT|CORP|COMP|PARTN)/.test(p) && // a company's form, not a name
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
  if (decimals?.length === 1) return null
  const value = Number(whole.replace(/\D/g, '') + '.' + (decimals?.length === 2 ? decimals : '00'))
  return value >= 1000 ? value : null // a loan amount, never a fee or a misread cents figure
}

export function extract(input) {
  const text = unstamped(deaccent(input))
  const flat = text.replace(/\s+/g, ' ')

  // MERS MIN: 18 digits passing Luhn, next to a MIN label.
  const mins = []
  for (const m of flat.matchAll(/(?<![\d-])(\d[\d\- ]{16,26}\d)(?!\d)/g)) {
    const digits = m[1].replace(/\D/g, '')
    if (digits.length !== 18 || !luhn(digits)) continue
    const label = /MIN\b[^0-9]{0,30}$/.test(flat.slice(Math.max(0, m.index - 40), m.index))
    if (label) mins.push(digits)
  }
  const mers_min = new Set(mins).size === 1 ? mins[0] : null

  // Use the principal in the note definition, or a directly labelled principal. A fee,
  // credit ceiling or separate obligation elsewhere on the deed is not the loan amount.
  const note = /(?:promissory note|["“]Note["”] means)/i.exec(flat)
  const definition = note
    ? flat.slice(note.index, note.index + 900).split(/later than|["“]Riders["”]/i)[0]
    : ''
  const label = new RegExp(
    String.raw`\b(?:(?:original )?loan amount|note amount|principal (?:amount|sum))\s*:?\s*\$\s*` +
      MONEY,
    'gi',
  )
  const principal = new RegExp(
    String.raw`\b(?:principal (?:amount|sum)|owes? (?:to )?Lender|signed the Note to pay Lender)[^$]{0,250}?\$\s*` +
      MONEY,
    'i',
  )
  const noteFigure = principal.exec(definition)
  const figures = [...flat.matchAll(label)]
  if (noteFigure) figures.push(noteFigure)
  const amounts = new Set(figures.map((m) => amountOf(m[1], m[2])))
  const ambiguous =
    /\b(?:line of credit agreement|open[- ]end (?:deed|line of credit)|credit limit of)\b/i.test(
      flat,
    ) ||
    figures.some((m) =>
      /\b(?:maximum|prior|previous|original balance|existing|credit limit|line of credit)\b/i.test(
        m.input.slice(Math.max(0, m.index - 35), m.index) + m[0],
      ),
    )
  // A second engine reading one figure cannot resolve contradictory printed figures.
  if (amounts.size > 1) throw new EvidenceError('CONFLICTING_PRINCIPAL')
  if (ambiguous || /\b(?:equity line of credit|credit line deed of trust|revolving credit line)\b/i.test(flat))
    throw new EvidenceError('UNVERIFIED_PRINCIPAL')
  const loan_amount = [...amounts][0] ?? null
  const note_amount =
    noteFigure || figures.some((m) => /^Note Amount/i.test(m[0])) ? loan_amount : null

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
    new RegExp(String.raw`\bNote\b[^.]{0,45}?\bdated\s+` + DATE, 'i').exec(dated)
  const note_date = noteMatch ? parseDate(noteMatch[1]) : null
  const maturityMatch =
    new RegExp(
      String.raw`(?:paid in full|pay this debt in full|full amount of (?:the )?debt|pay (?:all )?.{0,35}remaining balance)[^.]{0,80}?later than\s+` +
        DATE,
      'i',
    ).exec(dated) ??
    new RegExp(
      String.raw`(?:maturity date(?: for such debt)?,?\s*(?:of|is|shall be)?|upon maturity(?:\s+on)?|matures? on|maturing on|due and payable on)\s*[:,]?\s*` +
        DATE,
      'i',
    ).exec(dated)
  const maturity_date = maturityMatch ? parseDate(maturityMatch[1]) : null

  // Use only an explicit term or duration.
  const months =
    /\b(?:loan term|term of (?:the |this )?loan)\s*(?:is|:)?\s*(\d{1,3})\s*months\b/i.exec(dated)
  const years = /\bpayable\s+(\d{1,2})\s+years from the date of this\b/i.exec(dated)

  // Borrower(s)
  let raw = null
  let onePerLine = false
  let m =
    /(?:\(A\)\s*\W{0,2}Borrower\W{0,3}|Borrower[»"”'’])\s*(?:is|a|i|1s|ls)\s+(.+?)(?:,?\s*curren\w*\s+resid|,?\s*\w*ntly\s+\w*s\w?ding\b|\s+residing\s+at\b|\.?\s*Borrower is t\w{0,3}\s|\n\s*Borrower is|[\s•.]*\(B\)|[\s•.]*["“]?Lender["”]?\s+is\b)/is.exec(
      text,
    )
  if (m && m[1].length < 300) raw = m[1]
  if (raw === null) {
    // Older forms: "THIS MORTGAGE is made on May 9, 2025. The mortgagor is JANE DOE, A SINGLE WOMAN."
    m =
      /\bThe\s+(?:mortgagor|grantor|trustor)(?:s|\(s\))?\s+(?:is\/are|is|are)\s+(.+?)(?:(?<!\s[A-Z])\.\s|,?\s+whose (?:mailing )?address|\s*\()/i.exec(
        flat,
      )
    // A name starts with a capital: "the Mortgagor is justly indebted" is not one.
    if (m && m[1].length < 300 && /^[A-Z]/.test(m[1])) raw = m[1]
  }
  if (raw === null) {
    m =
      /(?<![A-Za-z])by[\W_]*\s*(.+?)\s*(?:[\W_]*[[I]?NOTE:|\(individually and collectively)/is.exec(
        text,
      )
    if (m && m[1].length < 200) [raw, onePerLine] = [m[1].replaceAll('_', ' '), true]
  }
  if (raw === null) {
    m = /given by\s+(.+?),\s+(?:an?)\s.{0,200}?as (?:trustor|grantor|mortgagor)/i.exec(flat)
    if (m) raw = m[1]
  }
  if (raw === null) {
    // "between X (referred to below as "Owner")", "among X, whose address is ... ("Grantor")",
    // "between the Mortgagor, X (herein "Borrower")".
    m =
      /\b(?:between|among)\s+(?:the\s+(?:Mortgagor|Grantor|Trustor),?\s+)?(.+?)\s*\((?:herein(?:after)?|referred to below as|the|collectively)?[^()"“”]{0,40}["“”']{0,2}(?:Owner|Borrower|Grantor|Mortgagor|Trustor)s?["“”']{0,3}\)/i.exec(
        flat,
      )
    if (m && m[1].length < 300) raw = m[1].replace(/,\s*whose address is.*?(?=\s+and\s+|$)/gi, '')
  }
  if (raw === null) {
    // A private lender's heading: 'TRUSTOR: Example Homes, LLC, an Arizona ... ("Borrower")'.
    m = /\bTRUSTOR:?\s+([A-Z][^()]{2,160}?)\s*\(\s*["“”']{0,2}\s*Borrower\b/.exec(flat)
    if (m) raw = m[1]
  }
  if (raw === null) {
    // Business, private and subordinate mortgages: "is made by X, a Florida limited liability
    // company, (hereinafter referred to as the "Borrower")", "by X and Y, Husband and Wife, with
    // principal address of ... (the "Mortgagors")", "(herein, the "Borrower" or "Mortgagor")".
    raw = namedBefore(flat, 'Borrower') ?? namedBefore(flat, 'Mortgagor')
  }
  const borrowers = raw === null ? null : splitNames(raw, onePerLine)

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
    const named = namedBefore(flat, 'Lender') ?? namedBefore(flat, 'Mortgagee')
    if (named) lender = tidyLender(named)
  }

  const program = /\b(?:FHA Case|Modified for FHA|FHA (?:Security Deed|Mortgage))\b/i.test(flat)
    ? 'FHA'
    : /\b(?:VA Case|Modified for VA|VA Guaranteed)\b/i.test(flat)
      ? 'VA'
      : /\b(?:USDA|Rural Development) (?:Loan|Case|Guaranteed)\b/i.test(flat)
        ? 'USDA'
        : /\bConventional (?:Loan|Mortgage)\b/i.test(flat)
          ? 'Conventional'
          : null
  const prepayment_penalty = /\bno prepayment (?:fee|penalty)\b/i.test(flat)
    ? false
    : riderTicked(flat, 'Prepayment Penalty Rider') === true
      ? true
      : null

  return {
    borrowers,
    lender,
    loan_amount,
    note_date,
    maturity_date,
    term_months: months ? Number(months[1]) : years ? Number(years[1]) * 12 : null,
    note_amount,
    mers_min,
    program,
    prepayment_penalty,
    ...instrumentFacts(text),
  }
}

// The riders list ('"Riders" means ... [X] Adjustable Rate Rider [ ] Condominium Rider ...').
// Keep only visible ticks and unambiguous empty boxes.
const CHECKED = /^[[(|]?[xX×☒☑✓✔Ⓧ][\])|IlJ1]?$/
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
  const condominium_rider = riderTicked(flat, 'Condominium Rider')
  const pud_rider = riderTicked(flat, 'Planned Unit Development Rider')
  const arm = riderTicked(flat, 'Adjustable Rate Rider')
  const interest_rate_type =
    arm === true || /\badjustable rate (?:note|loan|mortgage)\b/i.test(flat)
      ? 'Adjustable'
      : /\bfixed rate (?:note|loan|mortgage)\b/i.test(flat)
        ? 'Fixed'
        : null
  const loan_purpose = /\bpurchase money (?:security deed|mortgage|loan)\b/i.test(flat)
    ? 'Purchase'
    : /\b(?:purpose of (?:this |the )?loan is to refinance|refinance loan)\b/i.test(flat)
      ? 'Refinance'
      : null
  const priority =
    /\b(?:this (?:security (?:deed|instrument)|mortgage) (?:is|creates|constitutes) (?:a )?|lien priority:\s*)(first|second|third|fourth) lien\b/i.exec(
      flat,
    )
  return {
    trustee_name,
    condominium_rider,
    pud_rider,
    interest_rate_type,
    loan_purpose,
    lien_priority: priority ? capitalize(priority[1]) + 'Lien' : null,
    occupancy: riderTicked(flat, 'Second Home Rider') === true ? 'SecondHome' : null,
  }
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
// such as 2086 for 2056).
function possibleDates(record) {
  let note = record.note_date ?? null
  let end = record.end_date ?? null
  let term = record.term_months ?? null
  const recorded = /^\d{4}-\d{2}-\d{2}/.exec(record.recordDate)?.[0]
  if (note && recorded && note > recorded) note = null
  if (end && ((note && end <= note) || (recorded && end < recorded))) end = null
  if (term !== null && (term <= 0 || term > 600)) term = null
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

// Split only the collateral printed in the security deed.
const { parseAddress } = (() => {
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
    const last = STATE_ZIP.exec(parts.at(-1))
    if (!last || parts.length !== 3) return { street: '' }
    return {
      street: parts[0],
      city: parts[1],
      state: last[1],
      zip: last[2] ?? null,
      zip4: last[3] ?? null,
      unit: null,
    }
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
        if (i !== toks.length - 1 || i === 0) return { status: 'reason', reason: 'AMBIGUOUS_UNIT' }
        unit = t.slice(1)
        toks = toks.slice(0, i)
        unitSource = 'designator'
        break
      }
      if (UNIT_DESIGNATOR.test(t)) {
        if (!i || i + 2 !== toks.length || UNIT_DESIGNATOR.test(toks[i + 1]))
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

  return { parseAddress }
})()

// ---- address ----
// The address a mortgage prints -> the lexicon's `normalized_address`.
//
// Since lexicon #238 a Mortgage group must link each loan to a normalized_address, and free text is
// no longer accepted. The parts come from the address rules above. What a mortgage adds is the
// way its form prints an address: the state spelled out, and often no comma after the street.

const parseLine = (text) => parseAddress(text)

function splitCity(text, tail) {
  const words = text.split(' ')
  const found = []
  for (let i = 2; i < words.length; i++) {
    const city = words.slice(i).join(' ')
    if (
      !/^[A-Z][A-Z '-]*$/.test(city) ||
      /\b(?:N|NE|NW|S|SE|SW|E|W|APT|UNIT|STE|SUITE|LOT)\b/.test(city)
    )
      continue
    const parsed = parseLine(`${words.slice(0, i).join(' ')}, ${city}, ${tail}`)
    if (parsed.status === 'parsed' && parsed.fields.street_suffix_type) found.push(parsed)
  }
  return found.length === 1 ? found[0] : null
}

export function normalizeAddress(text) {
  const line = text
    .toUpperCase()
    .replace(/\./g, '')
    .replace(/_+/g, ',') // a blank line of the form, which OCR reads as underscores, ends a part
    .replace(/\s+/g, ' ')
    .replace(/(?:\s*,\s*)+/g, ', ')
    .replace(/^[ ,]+|[ ,]+$/g, '')
  if (
    /\b(?:UNKNOWN|UNASSIGNED|TBD|UNAVAILABLE|NONE|NULL|NOT ASSIGNED|NO ADDRESS|MULTIPLE|VARIOUS|VACANT|UNDETERMINED|N\/A|PO BOX|NOT APPLICABLE|NO STREET|NOT AVAILABLE|PENDING|UNNAMED|UNDEVELOPED)\b|[;&/]|\bAND\b/.test(
      line,
    )
  )
    return { reason: 'AMBIGUOUS_ADDRESS' }
  if (/^\d+(?:N[EW]?|S[EW]?|E|W)\s/.test(line)) return { reason: 'AMBIGUOUS_HOUSE_NUMBER' }
  const end = /[\s,]+(?:GEORGIA|GA)(?:[\s,]+(\d{5}(?:-?\d{4})?))?$/.exec(line)
  if (!end || (end[1] && !/^3[01]\d{3}/.test(end[1]))) return { reason: 'INVALID_STATE_OR_ZIP' }
  const tail = ['GA', end[1]].filter(Boolean).join(' ')
  const body = line
    .slice(0, end.index)
    .replace(/, (?=(?:APT|APARTMENT|UNIT|STE|SUITE|LOT|#) ?#?[A-Z0-9-]+(?:,|$))/, ' ')
    .replace(/\b(APT|UNIT|STE|SUITE)(?=\d)/g, '$1 ')
    .replace(/, (\d[0-9A-Z-]{0,5}), /, ' #$1, ')
  if ((body.match(/,/g) ?? []).length > 1) return { reason: 'EXTRA_PART' }
  const parsed = body.includes(',') ? parseLine(body + ', ' + tail) : splitCity(body, tail)
  if (parsed?.status !== 'parsed') return { reason: parsed?.reason ?? 'CITY_NOT_SEPARATE' }
  const f = parsed.fields
  if (
    !f.city_name ||
    f.city_name.length < 2 ||
    /\b(?:APT|APARTMENT|UNIT|SUITE|STE|LOT|BLDG|FLOOR)\b/.test(f.city_name) ||
    !/^[A-Z0-9 '-]+$/.test(f.street_name) ||
    !/[A-Z]/.test(f.street_name) ||
    /^(?:NA|X+)$/.test(f.street_name) ||
    /^0+[A-Z]?$/.test(f.street_number) ||
    /^(?:ST|STREET|RD|ROAD|AVENUE|AVE|DR|DRIVE|COURT|CT|LN|LANE|WAY|HWY|HIGHWAY)$/.test(
      f.street_name,
    ) ||
    /-/.test(f.street_number) ||
    /^(?:UNKNOWN|NA|X+|UNINCORPORATED|COBB COUNTY)$/.test(f.city_name) ||
    /^(?:0+|NA|TBD|NONE)$/.test(f.unit_identifier ?? '')
  )
    return { reason: 'INCOMPLETE_STREET_OR_UNIT' }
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
      county_name: 'Cobb',
    },
  }
}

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

function companyKey(name) {
  return name
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/\b([A-Z])\.(?=[A-Z]\b|\s|$)/g, '$1')
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(/\b(?:THE|LLC|INC|CORP|CORPORATION|CO|COMPANY|LTD|LP|LLP|PLLC|NA|FSB)\b/g, ' ')
    .replace(/\s+/g, '')
}

function applyPrintedRiders(loan, pages) {
  const join = (list) =>
    list
      .map((page) => page.vision || page.tesseract || page.livetext || '')
      .join(' ')
      .replace(/\s+/g, ' ')
  const riders = join(pages.slice(3))
  if (/\bthis (?:fixed\s*\/\s*)?adjustable rate rider is made\b/i.test(riders))
    loan.interest_rate_type = 'Adjustable'
  if (/\bthis (?:planned unit development|PUD) rider is made\b/i.test(riders))
    loan.planned_unit_development_rider_indicator = true
  if (/\bthis condominium rider is made\b/i.test(riders)) loan.condominium_rider_indicator = true
  const released = /occupancy.{0,80}deleted/i.test(riders)
  if (/\bthis second home rider is made\b/i.test(riders)) loan.occupancy = 'SecondHome'
  else if (/\bthis (?:1-4 family|investment property) rider is made\b/i.test(riders) && released)
    loan.occupancy = 'Investment'
}

export const config = { timeoutMs: 300000 }
const root = 'https://superiorcourtclerk.cobbcounty.gov/LandmarkWeb'

// The navigation payload identifies the record and the row of the repeated search.
// Validate both before trusting the page count or any of the clerk's fields.
function readRecord($, text, docId, rowNum) {
  const navigation = [...text.matchAll(/\bdata:\s*\{\s*id:\s*"(\d+)",\s*row:\s*"(\d+)",\s*time:/g)]
  if (navigation.length !== 1 || navigation[0][1] !== docId || navigation[0][2] !== rowNum)
    throw new EvidenceError('VIEWER_IDENTITY_MISMATCH')
  const values = (label) => {
    const field = $('td.boldTD').filter(
      (_, td) => $(td).text().replace(/\s+/g, ' ').trim() === label,
    )
    if (field.length > 1) throw new EvidenceError('DUPLICATE_DETAIL_FIELD')
    return (field.next('td').html() ?? '')
      .split(/<br\s*\/?>/i)
      .map((part) => $('<div>').html(part).text().replace(/\s+/g, ' ').trim())
      .filter(Boolean)
  }
  const value = (label) => {
    const parts = values(label)
    if (parts.length > 1) throw new EvidenceError('AMBIGUOUS_DETAIL_FIELD')
    return parts[0] ?? ''
  }
  const citation = value('Book/Page')
  const bookPage = /^(?:DE\s+)?(\d+)\s*\/\s*(\d+)$/.exec(citation)
  const [, book, page] = bookPage ?? []
  if (citation && (!bookPage || !/[1-9]/.test(book) || !/[1-9]/.test(page)))
    throw new EvidenceError('INVALID_BOOK_PAGE')
  const instrumentNumber = value('Instrument #') || (bookPage ? book + '-' + page : '')
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(value('Record Date'))
  const recordDate = date && [date[3], date[1].padStart(2, '0'), date[2].padStart(2, '0')].join('-')
  if (
    value('Doc Type') !== 'SECURITY DEED' ||
    !recordDate ||
    !Number.isFinite(Date.parse(recordDate)) ||
    new Date(recordDate).toISOString().slice(0, 10) !== recordDate ||
    !/^[A-Z0-9][A-Z0-9._-]*$/i.test(instrumentNumber) ||
    !/[1-9]/.test(instrumentNumber)
  )
    throw new EvidenceError('INVALID_DEED_DETAIL')
  const counts = [...text.matchAll(/var\s+imageCount\s*=\s*(\d+)\s*;/g)]
  const count = Number(counts[0]?.[1])
  if (
    counts.length !== 1 ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > 1000 ||
    value('Number of Pages') !== String(count)
  )
    throw new EvidenceError('INVALID_IMAGE_COUNT')
  return {
    instrumentNumber,
    recordDate,
    book,
    page,
    count,
    grantors: values('Grantor'),
    legal: values('Doc. Legals'),
    maturity: value('Maturity Date'),
  }
}

// Only positively labelled collateral. In particular, a party's street, mailing or return
// address cannot supply missing collateral. Keep form separators for parsing units and cities.
// With `invalid` (the deed's OCR readings), a text whose address cannot be cut out or does not
// parse is not refused here: its failure is kept and the text gives no address, so that another
// engine's valid reading can be used ("2 SAMPLE WAY [Cily), MARIETTA" next to "2 SAMPLE WAY
// [City], MARIETTA"). A unit printed after the address and a county conflict still refuse at once.
function collateral(text, invalid) {
  const flat = text.replace(/\s+/g, ' ')
  for (const m of flat.matchAll(
    /\b(?:property|premises|land) (?:is )?(?:located|situated|lying) in (?:the )?(?:county of ([a-z]+)(?=\s*[,.;:]|$|\s+(?:state|Georgia|GA|and|as|described|being)\b)|(?!the )([a-z]+) county)\b/gi,
  )) {
    if ((m[1] ?? m[2]).toUpperCase() !== 'COBB') throw new EvidenceError('CONFLICTING_COLLATERAL_COUNTY')
  }
  // Legal exhibits can supply a separate explicit county when form blanks
  // in the granting clause make the name illegible.
  for (const m of flat.matchAll(
    /\b(?:all that tract or parcel of land|land lot \d+)[^.;]{0,180}?\b([a-z]+) county,\s*(?:Georgia|GA)\b/gi,
  ))
    if (m[1].toUpperCase() !== 'COBB') throw new EvidenceError('CONFLICTING_COLLATERAL_COUNTY')
  const result = []
  let valid = true
  const invalidReading = (error) => {
    if (!invalid) throw error
    invalid.push(error)
    valid = false
  }
  const label =
    /\b(?:property described in (?:the |this )?security instrument and located at:?|Property (?:Street )?Address\s*[:#]|(?:the )?(?:real )?property or its address is commonly known as|(?:the )?premises located at:?|(?:the )?(?:subject|real) property (?:is )?(?:commonly known as|located at):?|(?:legal description|situs)\s*[-:]?\s*street address:|(?:(?:which|property) (?:currently )?)?has the (?:property )?address of,?)\s*/gi
  for (const match of flat.matchAll(label)) {
    const after = flat
      .slice(match.index + match[0].length, match.index + match[0].length + 240)
      .replace(/[[(|]\s*State\s*[\])|]/gi, ' ')
    const before = flat.slice(Math.max(0, match.index - 100), match.index)
    if (
      /\b(?:lender|borrower|mortgagee|MERS|grantee|grantor|trustee|servicer|bank|Inc|LLC|return|mailing|mail to|send to|notice|correspondence|prepared by)(?:['’]s)?[\s,."”)]*$/i.test(
        before,
      )
    )
      continue
    if (
      /has the address of/i.test(match[0]) &&
      !/property/i.test(match[0]) &&
      !/^.{0,195}?\(\s*(?:herein\s+)?["“”‘’']*Property Address/i.test(after) &&
      !/\b(?:parcel (?:id|number)|legal description|exhibit [a-z]|premises)\b/i.test(before)
    )
      continue
    const printed = after.split(
      /\s*\(\s*(?:herein\s+)?["“”‘’']*Property Address|\bTOGETHER WITH\b|\bTO HAVE AND TO HOLD\b/i,
    )[0]
    const end = /^(.{2,180}?\b(?:GA|Georgia)\s*,?\s*\d{5}(?:-?\d{4})?)\b/i.exec(printed)
    const raw = end?.[1] ?? /^(.{2,180}?\b(?:GA|Georgia))\s*$/i.exec(printed)?.[1]
    if (
      raw &&
      /^(?:\s*,?\s*)(?:#|APT\b|UNIT\b|SUITE\b|STE\b|BLDG\b|AND\s+\d)/i.test(
        printed.slice(raw.length),
      )
    )
      throw new EvidenceError('AMBIGUOUS_PROPERTY_ADDRESS')
    if (
      !raw ||
      /\b(?:property address|mailing address|return to|borrower|lender|trustee|PO BOX)\b/i.test(raw)
    ) {
      invalidReading(new EvidenceError('AMBIGUOUS_PROPERTY_ADDRESS'))
      continue
    }
    const line = raw
      .replace(/[[({|]\s*(?:Street|City)\s*[\])}|]/gi, ',')
      .replace(/[[(|]\s*State\s*[\])|]/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    // Some forms print an explicit unit twice. Require the unduplicated
    // version elsewhere on the deed before treating the two labels as one.
    const unitLine = line.replace(/((?:#|UNIT\b|APT\b)\s*([A-Z0-9-]+))\s+\2(?=\s*,)/i, '$1')
    const { address } = normalizeAddress(unitLine)
    if (!address) {
      invalidReading(new EvidenceError('INVALID_PROPERTY_ADDRESS'))
      continue
    }
    result.push({
      repeatedUnit: unitLine !== line,
      address,
      written: raw
        .replace(/[[({|]\s*(?:Street|City|State)\s*[\])}|]/gi, ' ')
        .replace(/_+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    })
  }
  return valid ? result : []
}

const idKey = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')
const partyKey = (s) =>
  cleanName(s).replace(/['&]/g, '').split(/\s+/).filter(Boolean).sort().join(' ')
function verifyDeed(texts, index, titles) {
  let corroborated = false
  for (const text of texts) {
    const header = text.slice(0, 1400)
    if (
      /\b(?:loan modification agreement|modification of an existing indebtedness|(?:assignment|cancellation|modification|release|satisfaction) of (?:a |the )?security deed)\b/i.test(
        header,
      )
    )
      throw new EvidenceError('UNEXPECTED_DOCUMENT_TYPE')
    for (const m of header.matchAll(
      /\b(?:Instrument|Inst|Document)\s*(?:No\.?|Number|#)\s*[:#]?\s*([A-Z0-9.-]*\d[A-Z0-9.-]*)/gi,
    )) {
      if (idKey(m[1]) !== idKey(index.instrumentNumber)) throw new EvidenceError('CONFLICTING_INSTRUMENT')
      corroborated = true
    }
    // Only the opening stamp gives the indexed first page. Running headers on
    // following sheets advance by one and legal exhibits can cite other deeds.
    const stamp = /\b(\d{8,})\s+Deed Book\s+\d+\s+(?:Page|pg)\s+\d+/i.exec(header)
    if (stamp && stamp[1] !== index.instrumentNumber) throw new EvidenceError('CONFLICTING_INSTRUMENT')
    if (stamp) corroborated = true
    for (const m of header.matchAll(
      /\b(?:Deed Book|Book|BK)\s*[:#]?\s*(\d+)\s*[,/-]?\s*(?:Page|PG)\s*[:#]?\s*(\d+)/gi,
    )) {
      if (!index.book || !index.page) continue
      if (+m[1] !== +index.book || +m[2] !== +index.page) throw new EvidenceError('CONFLICTING_BOOK_PAGE')
      corroborated = true
      break
    }
    for (const m of header.matchAll(
      /\b(?:Recorded(?: Date)?|Filed (?:and Recorded|for Record))\s*:?\s*(\d{1,2}\/\d{1,2}\/\d{4})\b/gi,
    ))
      if (parseDate(m[1]) !== index.recordDate) throw new EvidenceError('CONFLICTING_RECORDING_DATE')
    const words = cleanName(text).split(' ')
    if (
      index.grantors.some((g) => {
        const parts = cleanName(g)
          .split(' ')
          .filter((w) => w.length > 1 && !/^(LLC|INC|THE|AND|TRUST|ET|AL)$/.test(w))
        return (
          parts.length >= 2 &&
          words.some(
            (word, i) =>
              parts.includes(word) &&
              parts.every((w) => words.slice(i, i + parts.length + 2).includes(w)),
          )
        )
      })
    )
      corroborated = true
  }
  if (
    !corroborated ||
    !titles.some((t) => /\b(?:security deed|deed to secure debt|security instrument)\b/i.test(t))
  )
    throw new EvidenceError('UNVERIFIED_SECURITY_DEED')
}

function printedParcel(texts) {
  const ids = new Set()
  const abbreviated = []
  const fullSources = new Set()
  const printed = new Set()
  for (const [i, text] of texts.entries()) {
    for (const m of text.matchAll(
      /\b(?:Tax\s*\/?\s*)?(?:Parcel(?=\s*:)|Parcel\s*(?:ID(?:entification)?|No\.?|Number|#)(?:\s*Number)?|APN|PIN\b)\s*#?\s*:?\s*([\d-]+(?:[ \t]+\d+)*)/gi,
    )) {
      // A cover sheet may abbreviate district, land lot and parcel.
      // Never expand it into a PIN. Compare it to a complete number only
      // when independently printed on the deed and in the index.
      if (/^\d{1,2}-\d{1,4}-\d{1,3}$/.test(m[1])) {
        abbreviated.push(m[1].split('-').map(Number))
        continue
      }
      const id = m[1].replace(/[ -]/g, '')
      if (
        /^[A-Z]/i.test(text.slice(m.index + m[0].length)) ||
        !/^\d{11}$/.test(id) ||
        /^0+$/.test(id) ||
        /^(?:\s*[,;&/]\s*|\s+and\s+)\d/i.test(text.slice(m.index + m[0].length))
      )
        throw new EvidenceError('AMBIGUOUS_PARCEL')
      ids.add(id)
      if (i < texts.length - 1) printed.add(m[1])
      fullSources.add(i === texts.length - 1 ? 'index' : 'deed')
    }
  }
  if (ids.size > 1) throw new EvidenceError('CONFLICTING_PARCELS')
  const [id] = ids
  for (const [district, land, parcel] of abbreviated) {
    if (
      fullSources.size !== 2 ||
      !/^\d{6}0\d{3}0$/.test(id) ||
      +id.slice(0, 2) !== district ||
      +id.slice(2, 6) !== land ||
      +id.slice(7, 10) !== parcel
    )
      throw new EvidenceError('AMBIGUOUS_PARCEL')
  }
  return printed.size === 1 ? [...printed][0] : null
}

// Landmark's legal column repeats the same situs for each land lot. UNI also
// denotes subdivision phases, so it cannot establish a dwelling unit by itself.
function indexSitus(legal) {
  const results = []
  for (const description of legal) {
    const fields = {}
    const tags = [...description.matchAll(/\b([A-Z0-9]+):\s*/gi)]
    for (const [i, tag] of tags.entries()) {
      const key = tag[1].toUpperCase()
      if (!/^(?:STREETNUM|STREET|SUFF|DIR|CITY|STATE|ZIP|ADDR1)$/.test(key)) continue
      if (key in fields) throw new EvidenceError('DUPLICATE_SITUS_FIELD')
      fields[key] = description.slice(tag.index + tag[0].length, tags[i + 1]?.index).trim()
    }
    if (!Object.keys(fields).length) continue
    const { STREETNUM, STREET, SUFF, DIR, CITY, STATE, ZIP, ADDR1 } = fields
    const street = ADDR1 || [STREETNUM, STREET, SUFF, DIR].filter(Boolean).join(' ')
    if ((ADDR1 && (STREETNUM || STREET)) || (!ADDR1 && !(STREETNUM && STREET && CITY && STATE)))
      throw new EvidenceError('INCOMPLETE_INDEX_ADDRESS')
    if (!ADDR1) {
      const parsed = normalizeAddress(street + ', ' + CITY + ', ' + STATE + ' ' + (ZIP || ''))
      if (!parsed.address) throw new EvidenceError('INVALID_INDEX_ADDRESS')
      results.push(parsed.address)
    } else {
      // Partial historical rows can only corroborate the printed street.
      results.push({ partial: street })
    }
  }
  return results
}

function reconcileAddress(address, candidate, printed = false) {
  if (candidate.partial) {
    const parsed = normalizeAddress(
      candidate.partial + ', ' + address.city_name + ', ' + address.state_code,
    )
    if (!parsed.address) throw new EvidenceError('INVALID_INDEX_STREET')
    candidate = parsed.address
  }
  for (const [key, value] of Object.entries(candidate)) {
    if (value == null) continue
    if (address[key] != null && address[key] !== value)
      throw new EvidenceError('CONFLICTING_PROPERTY_ADDRESS')
    if (printed) address[key] = value
  }
}

function deedFacts(pages, index) {
  const engineTexts = (subset) =>
    ['vision', 'livetext', 'tesseract']
      .map((e) => subset.map((p) => p[e] ?? '').join('\n'))
      .filter((t) => t.trim())
  const texts = engineTexts(pages)
  const first = engineTexts(pages.slice(0, 1))
  const cover = first.some((t) => /\b(?:clerk['’]s |recording |document )?cover sheet\b/i.test(t))
  const titles = cover ? engineTexts(pages.slice(1, 2)) : first
  if (
    cover &&
    titles.some((t) =>
      /\b(?:loan modification agreement|(?:assignment|modification|release|cancellation|satisfaction) of (?:a |the )?security deed)\b/i.test(
        t,
      ),
    )
  )
    throw new EvidenceError('UNEXPECTED_DOCUMENT_TYPE')
  verifyDeed(first, index, titles)
  for (const [offset, page] of pages.entries()) {
    for (const body of engineTexts([page])) {
      const stamp = /^\s*(\d{8,})\s+Deed Book\s+(\d+)\s+(?:Page|pg)\s+(\d+)\b/i.exec(body)
      if (!stamp) continue
      if (stamp[1] !== index.instrumentNumber) throw new EvidenceError('CONFLICTING_INSTRUMENT')
      if (
        index.book &&
        index.page &&
        (+stamp[2] !== +index.book || +stamp[3] !== +index.page + offset)
      )
        throw new EvidenceError('CONFLICTING_BOOK_PAGE')
    }
  }
  // Take the valid OCR reading: an engine's unreadable address refuses only when no engine
  // read a valid one.
  const invalid = []
  const locations = texts.flatMap((text) => collateral(text, invalid))
  if (
    locations.some((l) => l.repeatedUnit) &&
    !locations.some((l) => !l.repeatedUnit && l.address.unit_identifier)
  )
    throw new EvidenceError('AMBIGUOUS_UNIT')
  if (!locations.length) throw invalid[0] ?? new EvidenceError('MISSING_PROPERTY_ADDRESS')
  const { address, written } = locations[0]
  for (const other of locations.slice(1)) reconcileAddress(address, other.address, true)
  for (const other of index.legal.flatMap((text) => collateral(text)))
    reconcileAddress(address, other.address)
  for (const other of indexSitus(index.legal)) reconcileAddress(address, other)
  // Keep the definition parser out of references to prior loans in later exhibits.
  // Check collateral, parcel numbers and units on the first four recorded pages.
  const readings = engineTexts(pages.slice(0, 4)).map(extract)
  if (!readings.length) throw new EvidenceError('UNREADABLE_DEED')
  const principals = new Set(readings.map((r) => r.loan_amount).filter((v) => v != null))
  if (!principals.size) throw new EvidenceError('MISSING_PRINCIPAL')
  if (principals.size > 1) throw new EvidenceError('CONFLICTING_PRINCIPAL')
  // Omit optional facts when two engines read the same field differently.
  const f = {}
  for (const key of Object.keys(readings[0])) {
    const values = readings.map((r) => r[key]).filter((v) => v != null)
    f[key] = new Set(values.map((v) => JSON.stringify(v))).size === 1 ? values[0] : null
  }
  const legal = index.legal.join(' ')
  const condo =
    readings.some((r) => r.condominium_rider === true) ||
    /\bCONDO(?:MINIUM)?\b/i.test(legal) ||
    texts.some((t) =>
      /\b(?:this condominium rider is made|condominium unit|unit [\w-]+ (?:of|in) [^.;]{0,100}condominium)\b/i.test(
        t,
      ),
    )
  // A subdivision's development unit is not necessarily a dwelling unit.
  const unitText = !condo && /\b(?:LOT|SUBDIVISION|PHASE)\b/i.test(legal) ? '' : legal
  const units = [
    ...unitText.matchAll(
      /\b(?:UNIT|APT|APARTMENT)\s*(?:NO\.?|NUMBER|#)?\s*([A-Z0-9-]*\d[A-Z0-9-]*)\b/gi,
    ),
  ]
  const deedUnits = new Set(
    texts.flatMap((text) =>
      [
        ...text.matchAll(/\bcondominium unit\s*(?:no\.?|number|#)?\s*([A-Z0-9-]*\d[A-Z0-9-]*)\b/gi),
      ].map((m) => m[1].toUpperCase()),
    ),
  )
  const indexedUnits = [...legal.matchAll(/\bUNI:\s*([A-Z0-9-]+)\b/gi)].map((m) =>
    m[1].toUpperCase(),
  )
  if (
    condo &&
    !address.unit_identifier &&
    deedUnits.size === 1 &&
    indexedUnits.length &&
    indexedUnits.every((v) => deedUnits.has(v) && !/^0+$/.test(v))
  )
    address.unit_identifier = [...deedUnits][0]
  if (condo && !address.unit_identifier) throw new EvidenceError('MISSING_CONDOMINIUM_UNIT')
  if (condo && indexedUnits.some((v) => v !== address.unit_identifier))
    throw new EvidenceError('CONFLICTING_UNIT')
  if (units.some((m) => m[1].toUpperCase() !== address.unit_identifier))
    throw new EvidenceError('CONFLICTING_UNIT')
  for (const unit of deedUnits)
    if (unit !== address.unit_identifier) throw new EvidenceError('CONFLICTING_UNIT')
  const parcel = printedParcel([...texts, legal])
  const borrowers = (f.borrowers ?? []).filter((name) =>
    index.grantors.some((g) => partyKey(name) === partyKey(g)),
  )
  // The detail page explicitly labels the maturity date. A disagreement with the
  // original instrument cannot be resolved by preferring the clerk's summary.
  const maturity = parseDate(index.maturity)
  const maturities = new Set([maturity, ...readings.map((r) => r.maturity_date)].filter(Boolean))
  const loan = toLoan(
    {
      ...index,
      ...f,
      property_address: written,
      end_date: maturities.size === 1 ? [...maturities][0] : null,
      mortgage_type: {
        FHA: 'Fha',
        VA: 'Va',
        USDA: 'UsdaRuralDevelopment',
        Conventional: 'Conventional',
      }[f.program],
      prepayment_penalty_indicator: f.prepayment_penalty,
      lender_name: f.lender,
      borrower_names: borrowers.length === f.borrowers?.length ? borrowers : null,
    },
    '13067',
  )
  applyPrintedRiders(loan, pages)
  const errors = validateLoan(loan)
  if (errors.length) throw new EvidenceError('INVALID_LOAN_FIELDS')
  return { loan, address, borrowers, parcel }
}

async function readEvidence({ input, readCapture, ocr }) {
  const entries = input.captures?.captures
  if (!Array.isArray(entries) || entries.some((entry) => !entry?.name || !entry.path))
    throw new EvidenceError('INVALID_MORTGAGE_CAPTURES')
  const documents = input.capture_documents
  const sources = new Map(entries.map((c) => [c.name, c.request]))
  if (
    !documents ||
    entries.some((c) => !documents[c.name]) ||
    sources.size !== entries.length ||
    new Set(entries.map((c) => c.path)).size !== entries.length
  )
    throw new EvidenceError('INVALID_MORTGAGE_CAPTURES')
  const post = (name, path) => {
    const req = sources.get(name)
    if (
      req?.url !== root + path ||
      req.method !== 'POST' ||
      req.headers?.['content-type'] !== 'application/x-www-form-urlencoded' ||
      Object.keys(req.headers).length !== 1 ||
      !req.body ||
      req.multiValueQueryString
    )
      throw new EvidenceError('INVALID_POST_PROVENANCE')
    return req.body
  }
  const viewer = /^id=(\d+)&row=(\d+)&time=[^&]+&navigationType=$/.exec(
    post('index-record', '/Document/Index'),
  )
  if (!viewer) throw new EvidenceError('MISSING_VIEWER_IDENTITY')
  const text = await readCapture('index-record')
  const index = readRecord(load(text), text, viewer[1], viewer[2])
  const { count } = index
  if (entries.length !== Math.min(4, count) + 1) throw new EvidenceError('INCOMPLETE_PAGE_SET')
  const pages = []
  for (let p = 1; p <= Math.min(4, count); p++) {
    const name = 'page-' + p
    const req = sources.get(name)
    const pairs = Object.entries(req?.multiValueQueryString ?? {})
    const one = (key) =>
      pairs
        .filter(([k]) => k.toLowerCase() === key)
        .flatMap(([, v]) => v)
        .join()
    if (
      req?.url !== root + '/Document/GetDocumentImage' ||
      req.method !== 'GET' ||
      req.headers ||
      req.body ||
      one('documentid') !== viewer[1] ||
      one('pagenum') !== String(p) ||
      pairs.some(([key]) => /token|session|cookie|passw|api[-_]?key|auth/i.test(key))
    )
      throw new EvidenceError('INVALID_PAGE_PROVENANCE')
    const uri = await readCapture(name)
    const prefix = 'data:image/png;base64,'
    if (!uri.startsWith(prefix)) throw new EvidenceError('MISSING_PAGE_IMAGE')
    const bytes = Buffer.from(uri.slice(prefix.length), 'base64')
    if (
      bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
      bytes.subarray(-12).toString('hex') !== '0000000049454e44ae426082'
    )
      throw new EvidenceError('INCOMPLETE_PAGE_IMAGE')
    const reading = ocr(bytes, { engines: true, pages: 1 })[0]
    if (!reading) throw new EvidenceError('UNREADABLE_PAGE')
    pages.push(reading)
  }
  return { sources, documents, index, pages, ...deedFacts(pages, index) }
}

export async function handler({ input, readCapture, ocr, writeJson, writeRelationship, reject }) {
  let record
  try {
    record = await readEvidence({ input, readCapture, ocr })
  } catch (error) {
    if (error instanceof EvidenceError) return reject(error.reason)
    throw error
  }
  const { sources, documents, index, pages, loan, address, borrowers, parcel } = record
  const link = (type, from, to) => writeRelationship({ type, from, to, name: from + '_to_' + to })
  for (const [name, request] of sources) {
    const ref = 'source_http_request_' + name.replace(/-/g, '_')
    await writeJson(ref, request)
    await link('source_http_request_has_source_document', ref, documents[name])
  }
  const evidence = async (type, name, value) => {
    await writeJson(name, value)
    const refs = pages.map((_, i) => 'page_' + (i + 1))
    if (type !== 'normalized_address') refs.unshift('index_record')
    for (const ref of refs)
      await link(type + '_has_source_http_request', name, 'source_http_request_' + ref)
  }
  await evidence('deed', 'deed_1', {
    deed_type: 'Security Deed',
    instrument_number: index.instrumentNumber,
    ...(index.book && index.page ? { book: index.book, page: index.page } : {}),
  })
  await evidence('loan', 'loan_1', loan)
  await link('loan_has_deed', 'loan_1', 'deed_1')
  await evidence('normalized_address', 'normalized_address_1', address)
  await link('loan_has_address', 'loan_1', 'normalized_address_1')
  if (parcel) {
    await evidence('parcel', 'parcel_1', { parcel_identifier: parcel })
    await link('parcel_has_loan', 'parcel_1', 'loan_1')
  }
  const companies = new Set()
  // Only corroborated borrowers get a loan edge. The lender and trustee are fields on the loan.
  for (const [i, raw] of borrowers.entries()) {
    const type = ORG.test(raw) ? 'company' : 'person'
    if (type === 'company') {
      if (companies.has(companyKey(raw))) continue
      companies.add(companyKey(raw))
    }
    const name = type + '_' + (i + 1)
    const person = personName(raw, index.grantors)
    if (type === 'person' && !person) continue
    await evidence(
      type,
      name,
      type === 'company'
        ? { name: raw, sunbiz_document_number: null }
        : {
            ...person,
            prefix_name: null,
            birth_date: null,
            us_citizenship_status: null,
            veteran_status: null,
          },
    )
    await link(type + '_has_loan', name, 'loan_1')
  }
}
