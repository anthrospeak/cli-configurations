// Mortgage form parsing adapted from the Osceola transform at cli-configurations 406be7e.
var fieldNames = [
  'borrowers',
  'lender',
  'loan_amount',
  'note_date',
  'maturity_date',
  'term_months',
  'mers_min',
  'program',
  'prepayment_penalty',
  'parcel_id',
  'trustee_name',
  'property_address',
  'legal_description',
  'condominium_rider',
  'pud_rider',
  'interest_rate_type',
  'loan_purpose',
  'lien_priority',
  'occupancy',
];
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
];
var DATE = String.raw`([A-Za-z]{3,10}\.?\s*\d{1,2}\s*[,.]?\s*\d{4})`;
var WATERMARKS = ['UNCERTIFIED', 'UNOFFICIAL', 'COPY'];
var KEEP = new Set(['LLC', 'INC', 'CORP', 'CO', 'OF', 'IN', 'ED', 'AL', 'TIFFANY']);
function luhn(digits) {
  let total = 0;
  [...digits].reverse().forEach((c, k) => {
    let d = Number(c);
    if (k % 2) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    total += d;
  });
  return total % 10 === 0;
}
function similarity(a, b) {
  const matches = (alo, ahi, blo, bhi) => {
    let best = 0;
    let bi = alo;
    let bj = blo;
    for (let i = alo; i < ahi; i++)
      for (let j = blo; j < bhi; j++) {
        let k = 0;
        while (i + k < ahi && j + k < bhi && a[i + k] === b[j + k]) k++;
        if (k > best) [best, bi, bj] = [k, i, j];
      }
    if (!best) return 0;
    return best + matches(alo, bi, blo, bj) + matches(bi + best, ahi, bj + best, bhi);
  };
  const total = a.length + b.length;
  return total ? (2 * matches(0, a.length, 0, b.length)) / total : 1;
}
function parseDate(s) {
  const m = /^([A-Za-z]{3,10})\.?\s*(\d{1,2})\s*[,.]?\s*(\d{4})/.exec(s.trim());
  if (!m) return null;
  const word = m[1].toUpperCase();
  let month = -1;
  let score = 0.6;
  for (const [i, name] of MONTHS.entries()) {
    const r = similarity(word, name);
    if (r > score || (r === score && (month < 0 || name > MONTHS[month]))) [month, score] = [i, r];
  }
  const [day, year] = [Number(m[2]), Number(m[3])];
  if (month < 0 || day < 1 || day > 31 || year < 1900 || year > 2100) return null;
  const pad = (n, w) => String(n).padStart(w, '0');
  return `${pad(year, 4)}-${pad(month + 1, 2)}-${pad(day, 2)}`;
}
function termFromDates(note, maturity) {
  if (!note || !maturity) return null;
  const [y1, m1] = note.split('-').map(Number);
  const [y2, m2] = maturity.split('-').map(Number);
  let months = (y2 - y1) * 12 + (m2 - m1);
  const rem = ((months % 12) + 12) % 12;
  months += rem <= 2 ? -rem : rem >= 10 ? 12 - rem : 0;
  return months > 0 ? months : null;
}
var deaccent = (s) => s.normalize('NFKD').replace(/\p{M}/gu, '');
function stripWatermark(s, minLength = 2) {
  return s
    .split(/\s+/)
    .filter(Boolean)
    .filter((tok) => {
      const t = tok.toUpperCase().replace(/[^A-Z]/g, '');
      const frag =
        t.length >= minLength && WATERMARKS.some((w) => w.includes(t) || similarity(t, w) >= 0.75);
      return !(frag && !KEEP.has(t));
    })
    .join(' ');
}
function cleanName(s) {
  return deaccent(s)
    .toUpperCase()
    .replace(/\bL\.?\s?L\.?\s?C\b\.?/g, 'LLC')
    .replace(/[^A-Z0-9&' ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
var VESTING = [
  String.raw`AS (HIS|HER|THEIR) SOLE AND SEPARATE PROPERTY`,
  String.raw`(HIS|HER) SOLE AND SEPARATE PROPERTY`,
  String.raw`AS (JOINT TENANTS|TENANTS IN COMMON|COMMUNITY PROPERTY)\b.*`,
  String.raw`JOINT TENANTS\b.*`,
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
].map((v) => new RegExp(v.replaceAll(' ', '[ \\t]+'), 'g'));
function splitNames(raw, onePerLine = false) {
  let s = deaccent(
    raw
      .split('\n')
      .map((line) => stripWatermark(line))
      .join('\n'),
  ).toUpperCase();
  if (!onePerLine) s = s.replaceAll('\n', ' ');
  s = s.replace(/^\W*(\(A\)\s*)?\W*BORROWER\W{0,3}\s*(IS|A|I|1S|LS)?\s+/, '');
  for (const v of VESTING) s = s.replace(v, ' ');
  s = s.replace(/,\s*(JR|SR|II|III|IV)\b\.?/g, ' $1');
  s = s.replace(/,\s*(L\.?\s?L\.?\s?C|INC|L\.?\s?P|LTD|CORP|CO|N\.?\s?A|PLLC|LLLP)\b\.?/g, ' $1');
  const parts = s
    .split(/\s+AND\s+|,|;|\n/)
    .map((p) => cleanName(p).replace(/^AND\s+/, ''))
    .filter(
      (p) =>
        p &&
        p.length > 2 &&
        p.includes(' ') && // one word is a city or a stray word, not a person or company
        !['A', 'AN', 'THE'].includes(p) &&
        !/RESID|ADDRESS|AGREEMENT|INSTRUMENT|SUBMITTER/.test(p) && // boilerplate, not a name
        // A number belongs to an address, except in a company's name ("SAMPLE 22D LLC",
        // "4 OAKS HOLDINGS INC"): one ending in its company form, with no ZIP or street word.
        (!/\d/.test(p) ||
          (/\b(?:LLC|L\.?L\.?C|INC|LP|LTD|CORP|CO|PLLC|LLLP|COMPANY|CORPORATION)\.?$/.test(p) &&
            !/\b\d{5}\b|\b(?:STREET|ST|AVENUE|AVE|ROAD|RD|SUITE|STE|DRIVE|DR|BLVD|LANE|LN|WAY|BOX|UNIT|APT|HWY|PKWY|CT|PL)\b/.test(
              p,
            ))),
    );
  return parts.length ? parts : null;
}
function namedBefore(flat, role) {
  const term = new RegExp(
    String.raw`\(([^()]{0,80}?)["“”']{1,2}` +
      role +
      String.raw`s?["“”']{0,2}(?:\s*(?:or|and)\s*["“”']{1,2}[A-Za-z]+s?["“”']{0,2})?\s*\)|,?\s*(?:herein(?:after)?\s+)?called\s+(?:the\s+)?["“”']?` +
      role +
      String.raw`\b`,
    'g',
  );
  for (const t of flat.matchAll(term)) {
    const prefix = t[1] ?? '';
    if (/\b(?:Bond|Owner|Borrower)\b/i.test(prefix)) continue;
    const window = flat.slice(Math.max(0, t.index - 320), t.index);
    const before = window.split(')').at(-1);
    if (
      /\bcollectively\b/i.test(prefix) &&
      (!/\bsingular or plural\b/i.test(prefix) || /undivided interest|\d\s*%/i.test(before))
    )
      continue;
    const whole = t.index <= 320 || before.length < window.length;
    const starts = [
      ...before.matchAll(
        // Word openers before "^", so a name at the very start is not read as "to NAME".
        /(?:\b(?:between|among|to|in favor of|for the benefit of|nominee for|by|and)\s+|(?<=\d)and\s+|(?<!\b[A-Z]|\b(?:Co|Inc|Corp|Ltd|St|Jr|Sr|Mr|Mrs|Ms|Dr|N\.A))\.\s+|[;:]\s+|^)(?=\S)/g,
      ),
    ]
      .filter((s) => s.index > 0 || s[0] !== '' || whole)
      .reverse();
    for (const s of starts) {
      if (
        /\band\s+$/.test(s[0]) &&
        !/(?:^|,|\d{5}|Borrower|Mortgagor|Grantor|Trustor|[;"”/])\s*$/.test(before.slice(0, s.index))
      )
        continue;
      const rest = before.slice(s.index + s[0].length);
      if (/["“”'](?:Owner|Borrower|Grantor|Mortgagor|Trustor)s?\b/i.test(rest)) break;
      const described =
        /,?\s+(?:an?|whose|its|which|organized|having|with|as|being|and its successors)\s/i.exec(rest);
      const name = (described ? rest.slice(0, described.index) : rest)
        .replace(/^[\s;:.,]*(?:the\s+)?/i, '')
        .replace(/^(?:Mortgagee|Beneficiary|Lender|Trustee)\b[\s,]*/i, '')
        .replace(/[\s,]+(?:and)?$/i, '');
      if (!/^[A-Z0-9]/.test(name) || name.length > 100) continue;
      if (
        /\b\d{5}(?:-\d{4})?$|\b(?:P\.?\s?O\.? Box|Street|St|Ave|Avenue|Road|Rd|Suite|Drive|Dr|Blvd|Lane|Way)\b/i.test(
          name,
        )
      )
        continue;
      if (/\b(?:Borrower|Mortgagor|Grantor|Trustor|address)\b/i.test(name)) break;
      return name;
    }
  }
  return null;
}
function tidyLender(value) {
  let v = stripWatermark(value).split(
    /(?:^|[\s.]+)Lender\s*is\s*an?\b|\s+Lender'?s address|\.\s+Lender\b|,\s+an?\s+(?=[A-Za-z])|\s+as\s+(?:beneficiary|lender|mortgagee)\b|\s*\((?:herein\w*|the)?\s*["“”]|\.?\s+(?:ICE Mortgage Technology|Wolters Kluwer|DocMagic|Ellie Mae)\b|\s+whose address\b/i,
  )[0];
  v = v
    .replace(/^[ .,;:]+|[ .,;:]+$/g, '')
    .replace(/,\s*In$/, ', Inc')
    .replace(
      /,?\s+(?:L\.?\s?L\.?\s?C|I\.\s?I\.\s?C|L[IU1]C|I[LI1]C|LL[CO(]?)\.?$/i,
      // OCR reads L as I
      ', LLC',
    );
  if (!v || /^an?\s+(?!&)|organized and existing/i.test(v)) return null;
  return v.replace(/[^A-Za-z]/g, '').length >= 5 ? v : null;
}
var MONEY = String.raw`(\d{1,3}(?:\s?[.,]\s?\d{3})+|\d{4,9})(?:\s?[.,/]\s?(\d{1,2}))?(?!\d)`;
function amountOf(whole, decimals) {
  const value = Number(whole.replace(/\D/g, '') + '.' + (decimals?.length === 2 ? decimals : '00'));
  return value >= 1e3 ? value : null;
}
function extract(input) {
  const text = deaccent(input);
  const flat = text.replace(/\s+/g, ' ');
  const mins = [];
  for (const m2 of flat.matchAll(/(?<![\d-])(\d[\d\- ]{16,26}\d)(?!\d)/g)) {
    const digits = m2[1].replace(/\D/g, '');
    if (digits.length !== 18 || !luhn(digits)) continue;
    const label = /MIN\b[^0-9]{0,30}$/.test(flat.slice(Math.max(0, m2.index - 40), m2.index));
    if (label || digits.startsWith('1')) mins.push({ label, at: m2.index, digits });
  }
  mins.sort((x, y) => Number(y.label) - Number(x.label) || x.at - y.at);
  const mers_min = mins[0]?.digits ?? null;
  let loan_amount = null;
  const us = new RegExp(
    String.raw`U\.?\s?S\.?(?!\.?\s?C\b)[^\d$]{0,4}[$S]\s*` + MONEY,
    // OCR may read "$" as "S"
  ).exec(flat);
  if (us) loan_amount = amountOf(us[1], us[2]);
  if (loan_amount === null) {
    const lost = /Dollars\s*\(?\s*U\.?\s?S\.?\s*\$\s*(?!\s*\d)/i.exec(flat);
    if (lost) loan_amount = amountInWords(flat.slice(Math.max(0, lost.index - 260), lost.index + 7));
  }
  if (loan_amount === null) {
    const n = /promissory note|"Note" means/i.exec(flat);
    if (n) {
      const window = flat.slice(n.index, n.index + 900).split(/later than|"Riders"/i)[0];
      const m2 = new RegExp(String.raw`\$\s?` + MONEY).exec(window);
      if (m2) loan_amount = amountOf(m2[1], m2[2]);
    }
  }
  if (loan_amount === null) {
    const m2 = new RegExp(
      String.raw`(?:principal (?:amou\w*|sum|balance)|Note Amount|in the (?:sum|amount) of|credit limit|Maximum Principal Balance|Maximum Credit)[^$]{0,140}?\$\s?` +
        MONEY,
      'i',
    ).exec(flat);
    if (m2) loan_amount = amountOf(m2[1], m2[2]);
  }
  if (loan_amount === null) {
    for (const m2 of flat.matchAll(
      new RegExp(
        // "Dollars (U.S. $1,000.00)", "dollars & no cents (U.S. ) 146,000.00)" (the $ read as a
        // bracket): safe only because the words must equal the figures.
        String.raw`Dollars(?:\s*(?:&|and)\s*no\s*cents)?\W{0,8}(?:U\.?\s?S\.?\s*)?[$)(]?\s?` + MONEY,
        'gi',
      ),
    )) {
      const value = amountOf(m2[1], m2[2]);
      const words = amountInWords(flat.slice(Math.max(0, m2.index - 260), m2.index + 7));
      if (value !== null && words !== null && Math.abs(words - value) < 0.5) {
        loan_amount = value;
        break;
      }
    }
  }
  const dated = flat.replace(
    /\b(\d{1,2})\s*(?:st|nd|rd|th)?\s+day\s+of\s+([A-Za-z]{3,10})\.?,?\s*(\d{4})/gi,
    '$2 $1, $3',
  );
  const noteMatch =
    new RegExp(String.raw`promissory note dated\s+` + DATE, 'i').exec(dated) ??
    new RegExp(String.raw`\bnote,?\s+dated\s+` + DATE, 'i').exec(dated) ??
    new RegExp(String.raw`\bis dated\s+(?:as of\s+)?` + DATE, 'i').exec(dated) ??
    new RegExp(String.raw`(?:Note|Agreement)\b[^.]{0,60}?\bdated\s+` + DATE, 'i').exec(dated) ?? // The instrument's own date: "THIS MORTGAGE is made on May 9, 2025", "THIS HOMESTEAD
    // LIEN CONTRACT AND DEED OF TRUST dated March 18, 2026", "This Mortgage is made this
    // 9th day of May, 2025".
    new RegExp(
      String.raw`\b(?:THIS|This)\s+(?:[A-Z][A-Za-z,'-]*\s+){1,9}?(?:is\s+|was\s+)?(?:made|dated|executed)\b[^.]{0,20}?` +
        DATE,
    ).exec(dated);
  const note_date = noteMatch ? parseDate(noteMatch[1]) : null;
  const maturityMatch =
    new RegExp(String.raw`later than\s+` + DATE, 'i').exec(dated) ??
    new RegExp(String.raw`\blater\b[^.]{0,30}?than\W[^.]{0,15}?` + DATE, 'i').exec(dated) ?? // Credit lines, balloon and commercial notes state the maturity date directly.
    new RegExp(
      String.raw`(?:maturity date,?\s*(?:of|is|shall be)?|matures? on|maturing on|due (?:and payable )?(?:upon|on))\s*,?\s*` +
        DATE,
      'i',
    ).exec(dated);
  const maturity_date = maturityMatch ? parseDate(maturityMatch[1]) : null;
  let raw = null;
  let onePerLine = false;
  let m =
    /(?:\(A\)\s*\W{0,2}Borrower\W{0,3}|Borrower[»"”'’])\s*(?:is|a|i|1s|ls)\s+(.+?)(?:,?\s*curren\w*\s+resid|,?\s*\w*ntly\s+\w*s\w?ding\b|\s+residing\s+at\b|\.?\s*Borrower is t\w{0,3}\s|\n\s*Borrower is|[\s•.]*\(B\)|[\s•.]*["“]?Lender["”]?\s+is\b)/is.exec(
      text,
    );
  if (m && m[1].length < 300) raw = m[1];
  if (raw === null) {
    m =
      /\bThe\s+(?:mortgagor|grantor|trustor)s?\s+(?:is|are)\s+(.+?)(?:\.\s|,?\s+whose (?:mailing )?address|\s*\()/i.exec(
        flat,
      );
    if (m && m[1].length < 300 && /^[A-Z]/.test(m[1])) raw = m[1];
  }
  if (raw === null) {
    m = /(?<![A-Za-z])by[\W_]*\s*(.+?)\s*(?:[\W_]*[[I]?NOTE:|\(individually and collectively)/is.exec(
      text,
    );
    if (m && m[1].length < 200) [raw, onePerLine] = [m[1].replaceAll('_', ' '), true];
  }
  if (raw === null) {
    m = /given by\s+(.+?),\s+(?:an?)\s.{0,200}?as (?:trustor|grantor|mortgagor)/i.exec(flat);
    if (m) raw = m[1];
  }
  if (raw === null) {
    m =
      /\b(?:between|among)\s+(?:the\s+(?:Mortgagor|Grantor|Trustor),?\s+)?(.+?)\s*\((?:herein(?:after)?|referred to below as|the|collectively)?[^()"“”]{0,40}["“”']{0,2}(?:Owner|Borrower|Grantor|Mortgagor|Trustor)s?["“”']{0,3}\)/i.exec(
        flat,
      );
    if (m && m[1].length < 300) raw = m[1].replace(/,\s*whose address is.*?(?=\s+and\s+|$)/gi, '');
  }
  if (raw === null) {
    raw = namedBefore(flat, 'Borrower') ?? namedBefore(flat, 'Mortgagor');
  }
  if (raw === null) {
    m = /\bParties\b[^\n]*\n\W*(?:\(A\)\s*)?([^\n]+)/.exec(text);
    if (m) raw = m[1];
  }
  const borrowers = raw === null ? null : splitNames(raw, onePerLine);
  let lender = null;
  for (const l of text.matchAll(
    /(?:\([A-Z]\)\s*\W{0,2}(?:The\s+)?[LDBbl]?[eE]nder\W{0,3}\w?|Lender[»"”'’]\w?)\s*(?:is\b|Ys\b|1s\b|ls\b|[;:])\s*([^\n]+)/gi,
  )) {
    lender = tidyLender(l[1]);
    if (lender && !/^[Tt]he\s+[a-z]/.test(lender)) break;
    lender = null;
  }
  if (lender === null) {
    const b =
      /\bThe beneficiary (?:is|under this \w+ \w+ is)\s+([A-Z][^,;]{2,80}?)(?:,|\s+which\b|\s+whose\b|\s*\()/.exec(
        flat,
      );
    if (b) lender = tidyLender(b[1]);
  }
  if (lender === null) {
    const named = namedBefore(flat, 'Lender') ?? namedBefore(flat, 'Mortgagee');
    if (named) lender = tidyLender(named);
  }
  if (lender === null) {
    m = /for the benefit of\s+(.+?),\s+an?\s/i.exec(flat);
    if (m && m[1].length < 120) lender = tidyLender(m[1]);
  }
  if (lender === null) {
    m =
      /\band\s+([A-Z][A-Za-z0-9 .,&'-]{2,80}?),\s+whose address is[^()]{0,200}\(referred to below as "?Lender"?\)/.exec(
        flat,
      );
    if (m) lender = tidyLender(m[1]);
  }
  if (lender === null) {
    const a = /Lender'?s address is\s+(\d+\s+[A-Za-z0-9 .]{6,40})/i.exec(flat);
    if (a) {
      const key = a[1]
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 14);
      const lines = text.split('\n');
      for (let k = 1; k < lines.length; k++) {
        if (
          !lines[k]
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '')
            .startsWith(key)
        )
          continue;
        const prev = lines[k - 1].trim();
        if (
          /\b(LLC|L\.L\.C|Inc|Corp|Corporation|Company|Bank|N\.A|Mortgage|Lending|Funding|Credit Union|Loans?|Financial|Group)\b/i.test(
            prev,
          )
        ) {
          lender = tidyLender(prev);
          break;
        }
      }
    }
  }
  const program =
    /FHA Case|Modified for FHA|HUD Handbook|\bFHA\s+(?:[A-Z][a-z]+\s+){0,2}(?:Deed of Trust|Mortgage)\b|\bFHA\s+DEED OF TRUST\b/i.test(
      flat,
    )
      ? 'FHA'
      : /VA Case|Modified for VA|Veterans Affairs|VA Guaranteed|\b\d{2}-\d{2}-\d-\d{6,8}\b/i.test(flat)
        ? 'VA'
        : /Rural Housing|Rural Development|USDA/i.test(flat)
          ? 'USDA'
          : /Fannie\s*Mae\s*\/\s*Freddie\s*Mac|UNIFORM INSTRUMENT/i.test(flat)
            ? 'GSE'
            : null;
  const prepayment_penalty =
    /Prepayment\s+(Fee\s+|Penalty\s+)?Rider|Prepayment\s+(Fee|Penalty)\b[^.]{0,60}?\bRider/i.test(flat)
      ? true
      : program
        ? false
        : null;
  return {
    borrowers,
    lender,
    loan_amount,
    note_date,
    maturity_date,
    term_months: termFromDates(note_date, maturity_date),
    mers_min,
    program,
    prepayment_penalty,
    parcel_id: parcelId(text),
    ...instrumentFacts(text),
  };
}
var CHECKED = /^[[(|]?[xX×☒☑✓✔Ⓧ*][\])|IlJ1]?$/;
var EMPTY = /^(?:\[\s*[\]J|]?|\[\]|\(\s*\)|[\]|IlJLCUD0Oo•·_—–☐□口▢-]|L\/|LJ|LI|_+)$/;
function riderMark(window, name) {
  const words = name
    .replace(/\./g, String.raw`\.?`)
    .split(' ')
    .join(String.raw`\s*`);
  const m = new RegExp(String.raw`(\[\s*[^\]\s]?\s*\]|\S{0,4})\s*` + words, 'i').exec(window);
  if (!m) return null;
  const mark = m[1];
  if (CHECKED.test(mark)) return true;
  if (EMPTY.test(mark)) return false;
  if (mark === '' || /^(?:ider|der|er|r|s)$/i.test(mark)) return 'absent';
  return null;
}
function riderTicked(flat, name) {
  const list2 =
    /"?Riders"?\s*means/i.exec(flat) ??
    /following Riders are to be|check box(?:es)? as applicable/i.exec(flat);
  if (!list2) return null;
  const window = flat.slice(list2.index, list2.index + 900);
  const mark = riderMark(window, name);
  return mark === 'absent' ? null : mark;
}
function trimAddress(v) {
  const zip = /^(.*?[A-Za-z].*?\b\d{5}(?:-\d{4})?)(?!\d)/.exec(v);
  if (zip) return zip[1];
  return v.split(
    /\s*\(\s*(?:herein\s*)?["“”']{0,2}\s*Property\b|["“”']{1,2}\s*Property Address|\bAddress["”']*\)|\bThis Property includes|\bTOGETHER\b/i,
  )[0];
}
function tidyPhrase(v, max) {
  const t = stripWatermark(v, 3)
    .replace(
      /[[(|]\s*(?:Str\w*|Ci[lt]\w*|Zip\s*Cod\w*|State|County)\s*[\])|]?|\b(?:city|street)l\b|\bIStre\w*/gi,
      ' ',
    )
    .replace(/[[(]\s*(?:Type|Name) of Recording Jurisd\w*\s*[\])|]/gi, ' ')
    .replace(/\s[|!]+(?=\s)/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:,.]+|[\s:,(]+$/g, '')
    .trim();
  return t.length >= 6 ? t.slice(0, max) : null;
}
function instrumentFacts(text) {
  const flat = text.replace(/\s+/g, ' ');
  let trustee_name = null;
  const t =
    /"?Trustee"?\s+is\s+(.+?)(?:\.\s+Trustee'?s (?:mailing )?address|,?\s+whose address|\.\s+The term|\s+Trustee'?s address|\s+with an address|\.\s*\(D\))/i.exec(
      flat,
    );
  if (t) trustee_name = tidyPhrase(t[1].replace(/^.*\b(?:Instrument|Agreement)\s+is\s+/i, ''), 120);
  if (!trustee_name) {
    const named = namedBefore(flat, 'Trustee');
    if (named) trustee_name = tidyPhrase(named, 120);
  }
  if (!trustee_name) {
    const to = /\bto\s+([A-Z][A-Za-z0-9 .,&'-]{3,80}?),\s+(?:as\s+)?trustee\b/.exec(flat);
    if (to) trustee_name = tidyPhrase(to[1], 120);
  }
  let property_address = null;
  for (const a of flat.matchAll(
    /\bhas the address of\s+(.+?)(?=\(\s*(?:herein\s+)?["“]{0,2}Property Address|TO HAVE AND TO HOLD|TOGETHER WITH|Borrower covenants|\bhas the address of|$)/gi,
  )) {
    const before = flat
      .slice(Math.max(0, a.index - 160), a.index)
      .split(/[.;]\s/)
      .at(-1);
    if (
      /(?:\([^()]{0,80}\)|\b(?:Inc|LLC|Corporation|Company|MERS|Bank|N\.A)\.?)\s*,?\s*(?:which|who|that)?\s*$/i.test(
        before,
      )
    )
      continue;
    const v = tidyPhrase(trimAddress(a[1].slice(0, 200)), 200);
    if (v && v.split(/\s+/).length >= 3 && !/^P\.?\s?O\.?\s*Box\b/i.test(v)) {
      property_address = v;
      break;
    }
  }
  if (!property_address) {
    const line = /^.*?\bProperty Address\s*[:#]\s*(\d[^\n]{8,150})$/im.exec(text);
    if (line) property_address = tidyPhrase(line[1], 200);
  }
  if (!property_address) {
    const known = /\baddress is commonly known as\s+(\d.{5,180}?\b\d{5}(?:-\d{4})?)\b/i.exec(flat);
    if (known) property_address = tidyPhrase(known[1], 200);
  }
  let legal_description = null;
  const l =
    /(?:described property located in the|following described (?:real )?property)(?:(?!APN|A\.P\.N|Parcel|Tax\b)[^:]){0,160}?(?::|County of [A-Za-z]+\s*\.|(?:[[(]\s*(?:Type|Name) of Recording Jurisd\w*\s*[\])|]\s*){2})\s*(.{6,1500}?)(?=\s+(?:APN|A\.P\.N|Parcel ID|Tax\s*\/?\s*Parcel|(?:which\s+)?(?:currently\s+)?has the address|Property Address|TOGETHER WITH|TO HAVE AND TO HOLD))/i.exec(
      flat,
    );
  if (l) legal_description = tidyPhrase(l[1], 600);
  if (!legal_description) {
    const see =
      /\b(SEE\s+(?:ATTACHED\s+)?(?:LEGAL DESCRIPTION|EXHIBIT|SCHEDULE)\b.{0,120}?)(?:\.(?=\s)|(?=\s+(?:APN|A\.P\.N|Parcel|which|BORROWER|TOGETHER|TO HAVE|The Real Property or its address)))/i.exec(
        flat,
      ) ??
      /more particularly described (?:on|in)\s+((?:the\s+)?Exhibit\s*"?A"?.{0,80}?)(?=\s*\(|\.\s)/i.exec(
        flat,
      );
    if (see) legal_description = tidyPhrase(see[1], 600);
  }
  if (legal_description)
    legal_description = tidyPhrase(
      legal_description.split(
        /\s+\S{0,8}\s*-?\s*(?:Sing\w*\s+Famil|Fannie\s*Ma[ce]|UNIFORM INSTRUMENT)/i,
      )[0],
      600,
    );
  const condominium_rider = riderTicked(flat, 'Condominium Rider');
  const pud_rider = riderTicked(flat, 'Planned Unit Development Rider');
  const arm = riderTicked(flat, 'Adjustable Rate Rider');
  const interest_rate_type = arm === true ? 'Adjustable' : arm === false ? 'Fixed' : null;
  const second = riderTicked(flat, 'Second Home Rider');
  const loan_purpose = /PURCHASE MONEY/i.test(flat)
    ? 'Purchase'
    : /renewal and extension|\brefinanc/i.test(flat)
      ? 'Refinance'
      : null;
  const lien_priority = /\b(?:subordinate|second|junior)\s+lien\b/i.test(flat)
    ? 'SecondLien'
    : /\bfirst lien\b/i.test(flat)
      ? 'FirstLien'
      : null;
  return {
    trustee_name,
    property_address,
    legal_description,
    condominium_rider,
    pud_rider,
    interest_rate_type,
    loan_purpose,
    lien_priority,
    occupancy: second === true ? 'SecondHome' : null,
  };
}
var PARCEL_LABELS = [
  String.raw`A\.?\s?P\.?\s?N\.?\s*\/\s*Tax\s*I\.?D\.?`,
  String.raw`A\.?\s?P\.?\s?N\.?`,
  String.raw`Assessor'?s?\s+Parcel\s*(?:No\.?|Number|#|I\.?D\.?)`,
  String.raw`Tax\s*\/?\s*Parcel\s*(?:I\.?D\.?)?\s*(?:No\.?|Number\(?s?\)?|#)?`,
  String.raw`Parcel\s*(?:I\.?D\.?|Identification)\s*(?:No\.?|Number\s*\(?s?\)?|#)?`,
  String.raw`Tax\s+Account\s+Number\(?s?\)?(?:\s+of\s+Real\s+Property)?`,
  String.raw`Tax\s+I\.?D\.?\s+or\s+PIN\s*#?`,
  String.raw`(?:Property|Folio)\s*(?:I\.?D\.?|No\.?|Number)`,
  String.raw`(?:Real Property\s+)?tax identification number is`,
  String.raw`\bRE\s?#`,
  // Duval County real estate number
  String.raw`\bPIN\b`,
].map(
  (label) =>
    new RegExp(String.raw`(?:^|[^A-Za-z])(?:` + label + String.raw`)\s*[#:.]?\s*[#:]?\s*(.*)`, 'i'),
);
function parcelId(text) {
  const lines = text.split('\n');
  for (const label of PARCEL_LABELS) {
    for (const [i, line] of lines.entries()) {
      const m = label.exec(line);
      if (!m) continue;
      const rest = m[1].trim() || (lines[i + 1] ?? '').trim();
      const token = /^[A-Z0-9][A-Z0-9.-]*[A-Z0-9]/i.exec(rest.split(/\s+which\b/i)[0])?.[0];
      if (!token) continue;
      const digits = token.replace(/\D/g, '');
      if (digits.length < 4 || (digits.length === 18 && luhn(digits))) continue;
      return token.replace(/[.]$/, '').toUpperCase();
    }
  }
  return null;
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
};
var SCALE = {
  THOUSAND: 1e3,
  MILLION: 1e6,
  BILLION: 1e9,
};
var WORDS = [...Object.keys(SMALL), 'HUNDRED', ...Object.keys(SCALE)];
function numberWord(token) {
  const t = token.toUpperCase().replace(/[^A-Z]/g, '');
  if (t.length < 3) return t === 'AND' ? 'AND' : null;
  if (t === 'AND') return 'AND';
  if (WORDS.includes(t)) return t;
  if (t[0] === 'I' && WORDS.includes('T' + t.slice(1))) return 'T' + t.slice(1);
  let best = null;
  let score = 0.85;
  for (const w of WORDS) {
    const r = similarity(t, w);
    if (r >= score) [best, score] = [w, r];
  }
  return best;
}
function amountInWords(text) {
  const flat = text.replace(/\s+/g, ' ');
  for (const m of flat.matchAll(/Dollars/gi)) {
    if (/^\s*AND\s+(?:\d{2}|NO)\s+CENTS/i.test(flat.slice(m.index + 7, m.index + 30))) continue;
    const before = flat.slice(Math.max(0, m.index - 260), m.index);
    const cents =
      /(\d{2}|NO)\s*\/\s*100(?:THS)?[\s*.-]*$/i.exec(before) ??
      /DOLLARS\s+AND\s+(\d{2}|NO)\s+CENTS[\s*.-]*$/i.exec(before);
    const head = cents ? before.slice(0, cents.index) : before;
    const tokens = head
      .replace(/[*_.,]/g, ' ')
      .replace(/&/g, ' AND ')
      .split(/[\s-]+/)
      .filter(Boolean);
    const run = [];
    for (let i = tokens.length - 1; i >= 0; i--) {
      const w = numberWord(tokens[i]);
      if (!w) break;
      run.unshift(w);
    }
    while (run[0] === 'AND') run.shift();
    if (!run.some((w) => w !== 'AND')) continue;
    let total = 0;
    let current = 0;
    for (const w of run) {
      if (w === 'AND') continue;
      if (w in SMALL) current += SMALL[w];
      else if (w === 'HUNDRED') current = (current || 1) * 100;
      else {
        total += (current || 1) * SCALE[w];
        current = 0;
      }
    }
    const value = total + current + (cents && /\d/.test(cents[1]) ? Number(cents[1]) / 100 : 0);
    if (value >= 1e3) return value;
  }
  return null;
}
var days = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;
function checkRecord(record2, texts, recordDate) {
  let amount_words = 'skip';
  if (record2.loan_amount !== null) {
    const written = texts.map(amountInWords).filter((v) => v !== null);
    if (written.length)
      amount_words = written.some((v) => Math.abs(v - record2.loan_amount) < 0.5) ? 'pass' : 'fail';
  }
  let dates = 'skip';
  const recorded = /^\d{4}-\d{2}-\d{2}/.exec(recordDate)?.[0];
  if (record2.note_date || record2.end_date) {
    dates = 'pass';
    if (record2.note_date && recorded && days(record2.note_date, recorded) < -1) dates = 'fail';
    if (record2.note_date && record2.end_date && record2.end_date <= record2.note_date) dates = 'fail';
    if (dates === 'pass' && record2.note_date && recorded && days(record2.note_date, recorded) > 730)
      dates = 'warn';
  }
  const term =
    record2.term_months === null
      ? 'skip'
      : record2.term_months % 12 === 0 && record2.term_months <= 600
        ? 'pass'
        : 'warn';
  const engines = record2.review.some((r) => r.startsWith('engines disagree')) ? 'fail' : 'pass';
  return { amount_words, dates, term, engines };
}
var list = (v) => (Array.isArray(v) && v.length ? v : null);
function possibleDates(record2) {
  let note = record2.note_date ?? null;
  let end = record2.end_date ?? null;
  let term = record2.term_months ?? null;
  const recorded = /^\d{4}-\d{2}-\d{2}/.exec(record2.recordDate ?? '')?.[0];
  if (note && recorded && Date.parse(note) - Date.parse(recorded) > 864e5) {
    note = null;
    term = null;
  }
  if ((note && end && end <= note) || (term !== null && term > 600)) {
    end = null;
    term = null;
  }
  return { note, end, term };
}
function toLoan(record2, fips) {
  const names = list(record2.borrower_names);
  const dates = possibleDates(record2);
  return {
    borrower_count: names ? names.length : null,
    condominium_rider_indicator: record2.condominium_rider ?? null,
    end_date: dates.end,
    interest_rate_type: record2.interest_rate_type ?? null,
    lender_name: record2.lender_name ?? null,
    lien_priority_type: record2.lien_priority ?? null,
    loan_amount: record2.loan_amount ?? null,
    loan_closing_date: null,
    // not stated separately on a recorded instrument
    loan_identifier: `${fips}:${record2.instrumentNumber}`,
    loan_purpose_type: record2.loan_purpose ?? null,
    loan_term_months: dates.term,
    mers_mortgage_identification_number: record2.mers_min ?? null,
    mortgage_type: record2.mortgage_type ?? null,
    note_amount: record2.note_amount ?? null,
    note_date: dates.note,
    note_rate_percent: null,
    occupancy: record2.occupancy ?? null,
    planned_unit_development_rider_indicator: record2.pud_rider ?? null,
    prepayment_penalty_indicator: record2.prepayment_penalty_indicator ?? null,
    property_address_as_written: record2.property_address ?? null,
    recording_date: /^\d{4}-\d{2}-\d{2}/.exec(record2.recordDate ?? '')?.[0] ?? null,
    trustee_name: record2.trustee_name ?? null,
  };
}
var STATES = {
  ALABAMA: 'AL',
  ALASKA: 'AK',
  ARIZONA: 'AZ',
  ARKANSAS: 'AR',
  CALIFORNIA: 'CA',
  COLORADO: 'CO',
  CONNECTICUT: 'CT',
  DELAWARE: 'DE',
  'DISTRICT OF COLUMBIA': 'DC',
  FLORIDA: 'FL',
  GEORGIA: 'GA',
  HAWAII: 'HI',
  IDAHO: 'ID',
  ILLINOIS: 'IL',
  INDIANA: 'IN',
  IOWA: 'IA',
  KANSAS: 'KS',
  KENTUCKY: 'KY',
  LOUISIANA: 'LA',
  MAINE: 'ME',
  MARYLAND: 'MD',
  MASSACHUSETTS: 'MA',
  MICHIGAN: 'MI',
  MINNESOTA: 'MN',
  MISSISSIPPI: 'MS',
  MISSOURI: 'MO',
  MONTANA: 'MT',
  NEBRASKA: 'NE',
  NEVADA: 'NV',
  'NEW HAMPSHIRE': 'NH',
  'NEW JERSEY': 'NJ',
  'NEW MEXICO': 'NM',
  'NEW YORK': 'NY',
  'NORTH CAROLINA': 'NC',
  'NORTH DAKOTA': 'ND',
  OHIO: 'OH',
  OKLAHOMA: 'OK',
  OREGON: 'OR',
  PENNSYLVANIA: 'PA',
  'RHODE ISLAND': 'RI',
  'SOUTH CAROLINA': 'SC',
  'SOUTH DAKOTA': 'SD',
  TENNESSEE: 'TN',
  TEXAS: 'TX',
  UTAH: 'UT',
  VERMONT: 'VT',
  VIRGINIA: 'VA',
  WASHINGTON: 'WA',
  'WEST VIRGINIA': 'WV',
  WISCONSIN: 'WI',
  WYOMING: 'WY',
};
var CODES = new Set(Object.values(STATES));
var DIRECTIONS = {
  N: 'N',
  S: 'S',
  E: 'E',
  W: 'W',
  NE: 'NE',
  NW: 'NW',
  SE: 'SE',
  SW: 'SW',
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  NORTHEAST: 'NE',
  NORTHWEST: 'NW',
  SOUTHEAST: 'SE',
  SOUTHWEST: 'SW',
};
var SUFFIX_CODES = new Set(
  'Aly Anx Arc Ave Bch Bg Bgs Blf Blfs Blvd Bnd Br Brg Brk Brks Btm Byp Byu Cir Cirs Clb Clf Clfs Cmn Cmns Cor Cors Cp Cpe Cres Crk Crse Crst Cswy Ct Ctr Ctrs Cts Curv Cv Cvs Cyn Dl Dm Dr Drs Dv Est Ests Expy Ext Exts Fall Fld Flds Fls Flt Flts Frd Frds Frg Frgs Frk Frks Frst Fry Ft Fwy Gdn Gdns Gln Glns Grn Grns Grv Grvs Gtwy Hbr Hbrs Hl Hls Holw Hts Hvn Hwy Inlt Is Isle Iss Jct Jcts Knl Knls Ky Kys Land Lck Lcks Ldg Lf Lgt Lgts Lk Lks Ln Lndg Loop Mall Mdw Mdws Mews Ml Mls Mnr Mnrs Msn Mt Mtn Mtns Mtwy Nck Opas Orch Oval Park Pass Path Pike Pkwy Pl Pln Plns Plz Pne Pnes Pr Prt Prts Psge Pt Pts Radl Ramp Rd Rdg Rdgs Rds Riv Rnch Row Rpd Rpds Rst Rte Rue Run Shl Shls Shr Shrs Skwy Smt Spg Spgs Spur Sq Sqs St Sta Stra Strm Sts Ter Tpke Trak Trce Trfy Trl Trlr Trwy Tunl Un Uns Upas Via Vis Vl Vlg Vlgs Vly Vlys Vw Vws Walk Wall Way Ways Wl Wls Xing Xrd Xrds'.split(
    ' ',
  ),
);
var SUFFIX_WORDS = {
  ALLEY: 'Aly',
  AV: 'Ave',
  AVE: 'Ave',
  AVENUE: 'Ave',
  BEND: 'Bnd',
  BLUFF: 'Blf',
  BOULEVARD: 'Blvd',
  BRANCH: 'Br',
  BRIDGE: 'Brg',
  BROOK: 'Brk',
  BYPASS: 'Byp',
  CANYON: 'Cyn',
  CAUSEWAY: 'Cswy',
  CENTER: 'Ctr',
  CIRCLE: 'Cir',
  CLIFF: 'Clf',
  CLUB: 'Clb',
  COMMON: 'Cmn',
  CORNER: 'Cor',
  COURSE: 'Crse',
  COURT: 'Ct',
  COURTS: 'Cts',
  COVE: 'Cv',
  CREEK: 'Crk',
  CRESCENT: 'Cres',
  CREST: 'Crst',
  CROSSING: 'Xing',
  CROSSROAD: 'Xrd',
  CURVE: 'Curv',
  DALE: 'Dl',
  DRIVE: 'Dr',
  ESTATE: 'Est',
  ESTATES: 'Ests',
  EXPRESSWAY: 'Expy',
  EXTENSION: 'Ext',
  FALLS: 'Fls',
  FERRY: 'Fry',
  FIELD: 'Fld',
  FIELDS: 'Flds',
  FLAT: 'Flt',
  FLATS: 'Flts',
  FOREST: 'Frst',
  FORGE: 'Frg',
  FORK: 'Frk',
  FORT: 'Ft',
  FREEWAY: 'Fwy',
  GARDEN: 'Gdn',
  GARDENS: 'Gdns',
  GATEWAY: 'Gtwy',
  GLEN: 'Gln',
  GREEN: 'Grn',
  GROVE: 'Grv',
  HARBOR: 'Hbr',
  HAVEN: 'Hvn',
  HEIGHTS: 'Hts',
  HIGHWAY: 'Hwy',
  HILL: 'Hl',
  HILLS: 'Hls',
  HOLLOW: 'Holw',
  INLET: 'Inlt',
  ISLAND: 'Is',
  JUNCTION: 'Jct',
  KEY: 'Ky',
  KNOLL: 'Knl',
  LAKE: 'Lk',
  LAKES: 'Lks',
  LANDING: 'Lndg',
  LANE: 'Ln',
  LODGE: 'Ldg',
  MANOR: 'Mnr',
  MEADOW: 'Mdw',
  MEADOWS: 'Mdws',
  MILL: 'Ml',
  MOUNT: 'Mt',
  MOUNTAIN: 'Mtn',
  ORCHARD: 'Orch',
  PARKWAY: 'Pkwy',
  PASSAGE: 'Psge',
  PINES: 'Pnes',
  PLACE: 'Pl',
  PLAIN: 'Pln',
  PLAINS: 'Plns',
  PLAZA: 'Plz',
  POINT: 'Pt',
  POINTE: 'Pt',
  PORT: 'Prt',
  PRAIRIE: 'Pr',
  RANCH: 'Rnch',
  RAPIDS: 'Rpds',
  REST: 'Rst',
  RIDGE: 'Rdg',
  RIVER: 'Riv',
  ROAD: 'Rd',
  ROUTE: 'Rte',
  SHOAL: 'Shl',
  SHORE: 'Shr',
  SHORES: 'Shrs',
  SKYWAY: 'Skwy',
  SPRING: 'Spg',
  SPRINGS: 'Spgs',
  SQUARE: 'Sq',
  STATION: 'Sta',
  STREAM: 'Strm',
  STREET: 'St',
  SUMMIT: 'Smt',
  TERRACE: 'Ter',
  TRACE: 'Trce',
  TRAIL: 'Trl',
  TRAILER: 'Trlr',
  TUNNEL: 'Tunl',
  TURNPIKE: 'Tpke',
  VALLEY: 'Vly',
  VIEW: 'Vw',
  VILLAGE: 'Vlg',
  VILLE: 'Vl',
  VISTA: 'Vis',
  WY: 'Way',
};
var suffixOf = (word) => {
  const w = word.replace(/\.$/, '').toUpperCase();
  const code = w.charAt(0) + w.slice(1).toLowerCase();
  return SUFFIX_WORDS[w] ?? (SUFFIX_CODES.has(code) ? code : null);
};
var UNIT = /^(?:APT|APARTMENT|UNIT|STE|SUITE|#|LOT|BLDG|NO)\.?$/i;
function toAddress(printed, place) {
  const tokens = (printed ?? '').toUpperCase().replace(/,/g, ' , ').split(/\s+/).filter(Boolean);
  let postal = null;
  let plus = null;
  const zip = /^(\d{5})(?:-(\d{4}))?$/.exec(tokens.at(-1) ?? '');
  if (zip) {
    tokens.pop();
    postal = zip[1];
    plus = zip[2] ?? null;
  }
  while (tokens.at(-1) === ',') tokens.pop();
  let state = null;
  for (const n of [3, 2, 1]) {
    const words = tokens.slice(-n).join(' ').replace(/\./g, '');
    const code = STATES[words] ?? (n === 1 && CODES.has(words) ? words : null);
    if (tokens.length > n && code) {
      state = code;
      tokens.splice(-n);
      break;
    }
  }
  while (tokens.at(-1) === ',') tokens.pop();
  // In an unpunctuated address, the city abbreviation is not a street suffix.
  if (/^ST\.?$/.test(tokens.at(-2)) && tokens.at(-1) === 'CLOUD')
    tokens[tokens.length - 2] = 'SAINT';
  const comma = tokens.lastIndexOf(',');
  let street = comma > 0 ? tokens.slice(0, comma) : tokens;
  let city = comma > 0 ? tokens.slice(comma + 1) : [];
  if (comma < 0) {
    const at = street.findLastIndex((t, i) => i > 1 && suffixOf(t));
    const after = at > 0 && (DIRECTIONS[street[at + 1]] ? at + 2 : at + 1);
    const end = after && UNIT.test(street[after] ?? '') && street[after + 1] ? after + 2 : after;
    if (end) {
      city = street.slice(end);
      street = street.slice(0, end);
    }
  }
  street = street.filter((t) => t !== ',');
  const number = /^\d+[A-Z]?(?:-\d+)?$/.test(street[0] ?? '') ? street.shift() : null;
  let unit = null;
  const marker = street.findIndex((t, i) => i > 0 && UNIT.test(t));
  if (marker > 0 && street[marker + 1]) {
    unit = street.slice(marker + 1).join(' ');
    street = street.slice(0, marker);
  }
  if (!unit && street.length > 2 && /^\d+[A-Z]?$/.test(street.at(-1)) && suffixOf(street.at(-2)))
    unit = street.pop();
  let post = null;
  if (street.length > 2 && DIRECTIONS[street.at(-1)] && suffixOf(street.at(-2)))
    post = DIRECTIONS[street.pop()];
  let suffix = null;
  if (street.length > 1 && suffixOf(street.at(-1))) suffix = suffixOf(street.pop());
  let pre = null;
  if (street.length > 1 && DIRECTIONS[street[0]]) pre = DIRECTIONS[street.shift()];
  const name = street.filter((t) => !/^(?:N|S|E|W|NE|NW|SE|SW)$/.test(t)).join(' ');
  const cityName = city
    .join(' ')
    .replace(/[^A-Z\s\-']/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const address = {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name || null,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: cityName || null,
    state_code: state ?? place?.state ?? null,
    postal_code: postal,
    plus_four_postal_code: plus,
    country_code: 'US',
  };
  if (place) address.county_name = place.county;
  return address;
}
var keyFields = ['loan_amount', 'note_date', 'maturity_date'];
var mortgageType = {
  FHA: 'Fha',
  VA: 'Va',
  USDA: 'UsdaRuralDevelopment',
  GSE: 'Conventional',
};
var nextPageFields = [
  'loan_amount',
  'note_date',
  'maturity_date',
  'term_months',
  'program',
  'prepayment_penalty',
  'parcel_id',
  'trustee_name',
  'property_address',
  'legal_description',
  'condominium_rider',
  'pud_rider',
  'interest_rate_type',
  'loan_purpose',
  'lien_priority',
  'occupancy',
];
var isBlank = (v) => v === null || v === void 0 || (Array.isArray(v) && !v.length);
var sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
var engineOrder = (t) => ['vision', 'livetext'].filter((e) => t[e] !== void 0);
function isCoverSheet(text) {
  const lines = text.split('\n').filter((l) => l.trim()).length;
  return (
    lines < 40 &&
    !/Borrower\W{0,3}\s*(is|a|i)\b|DEFINITIONS|Security Instrument|promissory note|trustor|mortgagor|grantor|"Owner"|"Lender"/i.test(
      text,
    )
  );
}
function read(texts) {
  const order = engineOrder(texts);
  const results = Object.fromEntries(order.map((e) => [e, extract(texts[e])]));
  const fields = {};
  const sources = {};
  const review = [];
  for (const name of fieldNames) {
    const engine = order.find((e) => !isBlank(results[e][name]));
    fields[name] = engine ? results[engine][name] : null;
    if (engine) sources[name] = engine;
  }
  for (const name of keyFields) {
    if (isBlank(fields[name])) review.push('missing ' + name);
    const [a, b] = order.map((e) => results[e][name]);
    if (order.length === 2 && !isBlank(a) && !isBlank(b) && !sameValue(a, b))
      review.push('engines disagree on ' + name);
  }
  return { fields, sources, review };
}
function needsNextPage(reading) {
  return nextPageFields.some((f) => isBlank(reading.fields[f]));
}
function readWithNextPage(reading, texts) {
  const fields = { ...reading.fields };
  const sources = { ...reading.sources };
  for (const engine of engineOrder(texts)) {
    const again = extract(texts[engine]);
    for (const f of nextPageFields)
      if (isBlank(fields[f]) && !isBlank(again[f])) {
        fields[f] = again[f];
        sources[f] = engine;
      }
  }
  return { fields, sources, review: [...reading.review] };
}
function coverParcel(reading, texts) {
  if (reading.fields.parcel_id) return reading;
  for (const engine of engineOrder(texts)) {
    const id = parcelId(texts[engine]);
    if (id)
      return {
        fields: { ...reading.fields, parcel_id: id },
        sources: { ...reading.sources, parcel_id: engine },
        review: [...reading.review],
      };
  }
  return reading;
}
function finish(reading, recordDate, texts) {
  const f = reading.fields;
  const term = termFromDates(f.note_date, f.maturity_date) ?? f.term_months;
  const review = reading.review.filter(
    (r) => !keyFields.some((k) => r === 'missing ' + k && !isBlank(f[k])),
  );
  const fields = {
    loan_amount: f.loan_amount,
    note_amount: f.loan_amount,
    note_date: f.note_date,
    end_date: f.maturity_date,
    term_months: term,
    mortgage_type: f.program ? mortgageType[f.program] : null,
    prepayment_penalty_indicator: f.prepayment_penalty,
    mers_min: f.mers_min,
    parcel_id: f.parcel_id,
    trustee_name: f.trustee_name,
    property_address: f.property_address,
    legal_description: f.legal_description,
    condominium_rider: f.condominium_rider,
    pud_rider: f.pud_rider,
    interest_rate_type: f.interest_rate_type,
    loan_purpose: f.loan_purpose,
    lien_priority: f.lien_priority,
    occupancy: f.occupancy,
    // Names read from the document. The county index stays the source of truth for parties.
    lender_name: f.lender,
    borrower_names: f.borrowers,
  };
  const checks = checkRecord(
    {
      loan_amount: f.loan_amount,
      note_date: f.note_date,
      end_date: f.maturity_date,
      term_months: term,
      review,
    },
    Object.values(texts).filter((t) => typeof t === 'string'),
    recordDate,
  );
  return { fields, sources: reading.sources, review, checks };
}
function textsOf(pages) {
  const texts = {};
  for (const engine of ['vision', 'livetext']) {
    if (!pages.length || pages.some((p) => typeof p[engine] !== 'string')) continue;
    texts[engine] = pages
      .map(
        (p, i) =>
          `=== PAGE ${i + 1} ===
` + p[engine],
      )
      .join('\n');
  }
  return texts;
}
// Keep identity extraction on the original opening pages. Read through the
// signature and rider pages for clauses that can amend standard covenants.
var pagesToRead = 32;
function record(pages, recordDate) {
  const cover = pages.length > 1 && isCoverSheet(pages[0].vision ?? pages[0].livetext ?? '');
  const start = cover ? 1 : 0;
  const first = pages.slice(start, start + 2);
  let reading = read(textsOf(first));
  const used = first.map((_, i) => start + i + 1);
  const more = [];
  for (let n = start + 2; n < pages.length && needsNextPage(reading); n++) {
    more.push(pages[n]);
    reading = readWithNextPage(reading, textsOf([...first, ...more]));
    used.push(n + 1);
  }
  if (cover) reading = coverParcel(reading, textsOf([pages[0]]));
  const all = textsOf(used.map((n) => pages[n - 1]));
  return { ...finish(reading, recordDate, all), pages: used };
}

// Some forms repeat the collateral after the summary on the first page.
// OCR can drop leading digits there. Prefer the legal clause when it pairs
// the street address with a Florida ZIP and a full Osceola property ID.
function collateral(pages) {
  for (const text of Object.values(textsOf(pages))) {
    const match = /\bMortgaged Property\b.{0,400}?\bcommonly known\s*as:\s*(\d[^:\n]{5,140}?\b(?:Florida|FL)\s+\d{5}(?:-\d{4})?)\s+Property ID No\.?:\s*R?(\d{6}-?\d{12})\b/is.exec(text);
    if (match) return { property_address: match[1], parcel_id: match[2] };
  }
  return null;
}

// Some commercial forms define the secured note after the collateral clauses.
// Limit rate matching to the initial rate, excluding margins, adjustments and caps.
function securedNote(pages, loan) {
  for (const text of Object.values(textsOf(pages))) {
    const flat = text.replace(/=== PAGE \d+ ===/g, ' ').replace(/\s+/g, ' ');
    const note = /The Secured Note payable by Borrower to the order of Lender\b/i.exec(flat);
    if (!note) continue;
    const clause = flat.slice(note.index, note.index + 1400);
    const maturity = new RegExp(String.raw`\bwhich matures on\s+` + DATE, 'i').exec(clause);
    const date = maturity && parseDate(maturity[1]);
    if (date && date > loan.recording_date && !loan.end_date) {
      loan.end_date = date;
      loan.loan_term_months = termFromDates(loan.note_date, date);
    }
    if (/\bVariable Interest Rate\b/i.test(clause)) {
      loan.interest_rate_type = 'Adjustable';
      const rate = /\((\d{1,2}(?:\.\d{1,3})?)\s*%\)\s*\(["“]?Initial Interest Rate\b/i.exec(clause);
      if (rate) loan.note_rate_percent = Number(rate[1]);
    }
  }
}

// The appraiser and Clerk index surname first. Avoid splitting unmarked
// compound surnames, trusts, or joint names into speculative individuals.
function indexedParty(value) {
  const name = value.trim().replace(/\s+/g, ' ')
  if (/\b(?:LLC|INC|CORPORATION|CORP|LTD|LLP|LP|BANK|ASSOCIATION)\.?$/i.test(name)) {
    return ['company', { name, sunbiz_document_number: null }]
  }
  if (/\b(?:TRUST|TRUSTEE|ESTATE|ET AL|AND|COMPANY|PARTNERS|HOLDINGS|INVESTMENTS)\b/i.test(name)) return null
  const parts = name.toUpperCase().split(' ')
  const suffix = { JR: 'Jr.', SR: 'Sr.', II: 'II', III: 'III', IV: 'IV' }[parts.at(-1)]
  if (suffix) parts.pop()
  if (parts.length < 2 || parts.length > 3 || !parts.every(p => /^[A-Z]+$/.test(p))) return null
  const [last, first, middle] = parts.map(p => p[0] + p.slice(1).toLowerCase())
  return ['person', {
    first_name: first, last_name: last, middle_name: middle || null, suffix_name: suffix || null,
    prefix_name: null, birth_date: null, veteran_status: null, us_citizenship_status: null,
  }]
}

// Osceola Clerk document and image captures.
var config = { timeoutMs: 3e5 };
async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const doc = JSON.parse(await readCapture('index-record'));
  const instrumentNumber = String(doc.file_num ?? '').trim();
  const recordDate = String(doc.rec_date).slice(0, 10);
  if (
    !/^\d+$/.test(instrumentNumber) ||
    !/^MTG[123]?$/.test(doc.type) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(recordDate) ||
    isNaN(Date.parse(recordDate))
  )
    throw Error('Invalid Osceola mortgage index record');
  const pages = ocr(readCaptureBytes('document'), { engines: true, pages: pagesToRead });
  const texts = pages.map((p) => (p.tesseract ? { vision: p.tesseract } : p));
  const { fields } = record(texts.slice(0, 4), recordDate);
  const secured = collateral(texts.slice(0, 4));
  if (secured) Object.assign(fields, secured);
  if (!fields.property_address) throw Error('Mortgage has no readable property address');
  const address = toAddress(fields.property_address, { state: 'FL', county: 'Osceola' });
  if (!address.street_name || !address.street_number || address.state_code !== 'FL')
    throw Error('Review the property address in this instrument');
  const loan = toLoan({ ...fields, instrumentNumber, recordDate }, '12097');
  securedNote(texts.slice(0, 6), loan);
  const full = Object.values(textsOf(texts)).join(' ').replace(/\s+/g, ' ');
  const riders = Object.values(textsOf(texts.slice(4))).join(' ').replace(/\s+/g, ' ');
  if (/\bthis (?:planned unit development|PUD) rider\b/i.test(riders)) {
    loan.planned_unit_development_rider_indicator = true;
  }
  if (/\bthis condominium rider\b/i.test(riders)) loan.condominium_rider_indicator = true;
  if (/\bthis adjustable rate rider\b/i.test(riders)) loan.interest_rate_type = 'Adjustable';
  const waived = /(?:occupancy|section 6|paragraph 6).{0,100}(?:deleted|replaced|waived)/i.test(riders);
  if (/\bthis second home rider\b/i.test(riders)) loan.occupancy = 'SecondHome';
  else if (waived && /\bthis (?:1-4 family|investment property) rider\b/i.test(riders)) {
    loan.occupancy = 'Investment';
  } else if (!waived && Number(doc.doc_pages) === texts.length &&
      /\bBorrower (?:must|shall) occupy.{0,80}property as borrower['’]?s principal residence/i.test(full)) {
    loan.occupancy ??= 'PrimaryResidence';
  }
  // Exclude the nominee. A sole indexed mortgagee must also be named in
  // the instrument as mortgagee before using it as the missing lender.
  const mortgagees = doc.indir_label === 'MORTGAGEE' && Array.isArray(doc.reverse_parties)
    ? doc.reverse_parties.map((v) => v.trim()).filter((v) => v && !/^(?:MERS\b|MORTGAGE ELECTRONIC REGISTRATION SYSTEMS\b)/i.test(v))
    : [];
  if (!loan.lender_name && mortgagees.length === 1) {
    const key = (s) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const lender = key(mortgagees[0]);
    if (lender && Object.values(textsOf(texts)).some((s) => key(s).includes(lender + 'ASMORTGAGEE'))) {
      loan.lender_name = mortgagees[0];
    }
  }
  await writeJson('loan', loan);
  const deed = { deed_type: 'Mortgage', instrument_number: instrumentNumber };
  for (const field of ['book', 'page']) {
    const value = String(doc[field] ?? '').trim();
    if (/^\d+$/.test(value) && Number(value) > 0) deed[field] = value;
  }
  await writeJson('deed', deed);
  await writeRelationship({ type: 'loan_has_deed', name: 'rel_deed', from: 'loan', to: 'deed' });
  const parties = doc.direct_label === 'MORTGAGOR' && Array.isArray(doc.direct_parties)
    ? doc.direct_parties.map(indexedParty).filter(Boolean)
    : [];
  const mortgagorCount = parties.length;
  if (loan.lender_name && /\b(?:LLC|INC|CORPORATION|CORP|LTD|BANK|ASSOCIATION|CREDIT UNION)\.?$/i.test(loan.lender_name)) {
    parties.push(['company', { name: loan.lender_name, sunbiz_document_number: null }]);
  }
  const entities = [];
  for (const [index, [type, data]] of parties.entries()) {
    const from = type + '_' + (index + 1);
    await writeJson(from, data);
    await writeRelationship({ type: type + '_has_loan', name: 'rel_' + from, from, to: 'loan' });
    entities.push({ type, from, indexed: index < mortgagorCount });
  }
  await writeJson('normalized_address', address);
  await writeRelationship({
    type: 'loan_has_address',
    name: 'loan_has_address',
    from: 'loan',
    to: 'normalized_address',
  });
  const strap = String(fields.parcel_id ?? '')
    .replace(/[\s-]/g, '')
    .toUpperCase();
  if (/^\d{6}[A-Z0-9]{12}$/.test(strap)) {
    await writeJson('parcel', { parcel_identifier: strap });
    await writeRelationship({
      type: 'parcel_has_loan',
      name: 'parcel_has_loan',
      from: 'parcel',
      to: 'loan',
    });
  }
  for (const capture of input.captures.captures) {
    if (!['index-record', 'document'].includes(capture.name)) continue;
    const index = capture.name === 'index-record';
    const to = index ? 'source_http_request_index' : 'source_http_request_pdf';
    await writeJson(to, capture.request);
    const refs = index ? [['deed', 'deed']] : [['normalized_address', 'normalized_address']];
    for (const party of entities) {
      if (party.indexed === index) refs.push([party.type, party.from]);
    }
    if (!index && /^\d{6}[A-Z0-9]{12}$/.test(strap)) refs.push(['parcel', 'parcel']);
    for (const [type, from] of [['loan', 'loan'], ...refs]) {
      await writeRelationship({ type: type + '_has_source_http_request', name: 'rel_' + from + '_' + to, from, to });
    }
    if (input.capture_documents) {
      await writeRelationship({
        type: 'source_http_request_has_source_document', name: 'rel_document_' + to,
        from: to, to: input.capture_documents[capture.name],
      });
    }
  }
}
export { config, handler };
