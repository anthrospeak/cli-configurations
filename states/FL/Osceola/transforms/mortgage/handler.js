// Mortgage form parsing adapted from the Osceola transform at cli-configurations 406be7e.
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
function parseDate(s) {
  const m = /^([A-Za-z]{3,10})\.?\s*(\d{1,2})\s*[,.]?\s*(\d{4})/.exec(s.trim());
  if (!m) return null;
  const word = m[1].toUpperCase();
  const month = MONTHS.findIndex(name => name === word || name.slice(0, 3) === word);
  const year = Number(m[3]), day = Number(m[2]);
  if (month < 0 || year < 1900 || year > 2100 || day < 1 ||
      day > new Date(Date.UTC(year, month + 1, 0)).getUTCDate()) return null;
  return [year, String(month + 1).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
}
var deaccent = (s) => s.normalize('NFKD').replace(/\p{M}/gu, '');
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
  const name = value.split(/(?:\s+Lender\s+is\s+an?\b|\s+Lender'?s address|\.\s+Lender\b|,\s+an?\s|\s+as\s+lender\b|\s*\((?:herein\w*|the)?\s*["“”])/i)[0]
    .replace(/^[ .,;:]+|[ .,;:]+$/g, '');
  return /^[A-Za-z0-9][A-Za-z0-9 .,&'-]{3,99}$/.test(name) &&
    !/^(?:an? |the )|organized and existing|nominee|mortgage electronic registration|\bMERS\b/i.test(name) ? name : null;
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
    if (label) mins.push({ label, at: m2.index, digits });
  }
  mins.sort((x, y) => Number(y.label) - Number(x.label) || x.at - y.at);
  const mers_min = mins[0]?.digits ?? null;
  // Read the promise to pay. Fees, future advances and maximum liens are not the principal.
  const amounts = [];
  if (!/\b(?:revolving (?:credit|line)|credit limit|line of credit|reverse mortgage)\b/i.test(flat)) {
    const commitment = /\b(?:principal (?:sum|amount) of|(?:promises? to |to )pay (?:the )?lender|owes (?:the )?lender|mortgagor in the sum of|original principal amount[: ])\b/gi;
    for (const match of flat.matchAll(commitment)) {
      if (/\b(?:maximum|additional|up to)\s*$/i.test(flat.slice(0, match.index))) continue;
      const clause = flat.slice(match.index + match[0].length, match.index + 360);
      const principal = new RegExp(String.raw`^[^$]{0,270}?(?:\$|U[.,]?\s*S[.,]?\s*\$?)\s*` + MONEY, 'i').exec(clause);
      if (!principal || /\b(?:interest rate|maximum|fee|tax|escrow|penalty|insurance)\b/i.test(clause.slice(0, principal[0].length))) continue;
      const amount = amountOf(principal[1], principal[2]);
      if (amount) amounts.push(amount);
    }
  }
  const dated = flat.replace(
    /\b(\d{1,2})\s*(?:st|nd|rd|th)?\s+day\s+of\s+([A-Za-z]{3,10})\.?,?\s*(\d{4})/gi, '$2 $1, $3');
  const note = new RegExp(String.raw`\b(?:promissory )?note,?\s+dated\s+` + DATE, 'i').exec(dated);
  const maturity = new RegExp(String.raw`(?:pay(?:ment)?[^.]{0,110}later than|maturity date(?: is| of)?|matures on)\s+` + DATE, 'i').exec(dated);
  const note_date = note && parseDate(note[1]);
  const maturity_date = maturity && parseDate(maturity[1]);
  let lender = null;
  for (const l of text.matchAll(
    /(?:\([A-Z]\)\s*\W{0,2}(?:The\s+)?[LDBbl]?[eE]nder\W{0,3}\w?|Lender[»"”'’]\w?)\s*(?:is\b|Ys\b|1s\b|ls\b|[;:])\s*([^\n]+)/gi,
  )) {
    lender = tidyLender(l[1]);
    if (lender && !/^[Tt]he\s+[a-z]/.test(lender)) break;
    lender = null;
  }
  if (!lender) {
    const named = namedBefore(flat, 'Lender');
    if (named) lender = tidyLender(named);
  }
  const trustee = /\bTrustee["”]? is (.{3,100}?)(?:\. Trustee|, whose address|\. The term)/i.exec(flat);
  const term = /\b(?:loan term|term of (?:the|this) (?:loan|note))\s*(?:is|:|of)?\s*(\d+)\s+(months?|years?)\b/i.exec(flat);
  return {
    amounts, note_date, maturity_date, lender, mers_min,
    term_months: term ? Number(term[1]) * (/year/i.test(term[2]) ? 12 : 1) : null,
    trustee_name: trustee?.[1] || null,
    mortgage_type: /FHA Case (?:No|Number|#)|Modified for FHA/i.test(flat) ? 'Fha' :
      /VA Case (?:No|Number|#)|VA Guaranteed Loan/i.test(flat) ? 'Va' :
      /USDA Rural Development Loan/i.test(flat) ? 'UsdaRuralDevelopment' : null,
    loan_purpose: /\bPURCHASE MONEY MORTGAGE\b/i.test(flat) ? 'Purchase' : null,
    lien_priority: /\bthis (?:mortgage|security instrument) is a second lien\b/i.test(flat) ? 'SecondLien' :
      /\bthis (?:mortgage|security instrument) is a first lien\b/i.test(flat) ? 'FirstLien' : null,
    condominium_rider: riderTicked(flat, 'Condominium Rider') === true ? true : null,
    pud_rider: riderTicked(flat, 'Planned Unit Development Rider') === true ? true : null,
    interest_rate_type: riderTicked(flat, 'Adjustable Rate Rider') === true ? 'Adjustable' : null,
    occupancy: riderTicked(flat, 'Second Home Rider') === true ? 'SecondHome' : null,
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
function toLoan(record2, fips) {
  return {
    borrower_count: record2.borrower_count ?? null,
    condominium_rider_indicator: record2.condominium_rider ?? null,
    end_date: record2.maturity_date,
    interest_rate_type: record2.interest_rate_type ?? null,
    lender_name: record2.lender ?? null,
    lien_priority_type: record2.lien_priority ?? null,
    loan_amount: record2.loan_amount ?? null,
    loan_closing_date: null,
    // not stated separately on a recorded instrument
    loan_identifier: `${fips}:${record2.instrumentNumber}`,
    loan_purpose_type: record2.loan_purpose ?? null,
    loan_term_months: record2.term_months ?? null,
    mers_mortgage_identification_number: record2.mers_min ?? null,
    mortgage_type: record2.mortgage_type ?? null,
    note_amount: record2.note_amount ?? null,
    note_date: record2.note_date,
    note_rate_percent: null,
    occupancy: record2.occupancy ?? null,
    planned_unit_development_rider_indicator: record2.pud_rider ?? null,
    prepayment_penalty_indicator: record2.prepayment_penalty_indicator ?? null,
    property_address_as_written: record2.property_address ?? null,
    recording_date: /^\d{4}-\d{2}-\d{2}/.exec(record2.recordDate ?? '')?.[0] ?? null,
    trustee_name: record2.trustee_name ?? null,
  };
}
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
  BLV: 'Blvd',
};
var suffixOf = (word) => {
  const w = word.replace(/\.$/, '').toUpperCase();
  const code = w.charAt(0) + w.slice(1).toLowerCase();
  return SUFFIX_WORDS[w] ?? (SUFFIX_CODES.has(code) ? code : null);
};
// Parse only situs/collateral fields. Keep directionals, units and ZIP+4 distinct.
function address(row) {
  if (typeof row.SitusStreet !== 'string' || typeof row.situsCity !== 'string') return null
  const street = row.SitusStreet?.trim().toUpperCase().replace(/\./g, '').replace(/\s+/g, ' ') || ''
  const city = row.situsCity?.trim().toUpperCase().replace(/\./g, '').replace(/\s+/g, ' ').replace(/^ST CLOUD$/, 'SAINT CLOUD')
  const zip = /^(3\d{4})(?:-?(\d{4}))?$/.exec(String(row.situsZip || '').trim())
  const parts = street.replace(/\s*#\s*/g, ' # ').trim().split(/\s+/)
  const number = parts.shift()
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !zip || !city || !/^[A-Z][A-Z '-]+$/.test(city) ||
      /\b(?:UNKNOWN|UNASSIGNED|UNAVAILABLE|TBD|NONE|NULL|UNADDRESSED)\b/.test(street + ' ' + city)) {
    return null
  }
  const dirs = { NORTH:'N', SOUTH:'S', EAST:'E', WEST:'W', NORTHEAST:'NE', NORTHWEST:'NW', SOUTHEAST:'SE', SOUTHWEST:'SW' }
  const dir = s => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : dirs[s]
  let unit = null
  const marker = parts.findIndex(s => /^(?:APT|APARTMENT|UNIT|STE|SUITE|#|LOT|BLDG|NO)$/.test(s))
  if (marker >= 0) {
    const tail = parts.splice(marker)
    tail.shift()
    if (tail[0] === '#') tail.shift()
    if (tail.length !== 1 || !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(tail[0])) return null
    unit = tail[0]
  } else if (parts.length > 2 && suffixOf(parts.at(-2)) && !dir(parts.at(-1)) &&
             /^(?:[A-Z]|[A-Z]?\d+[A-Z]?(?:-\w+)?)$/.test(parts.at(-1))) {
    unit = parts.pop()
  }
  const post = parts.length > 2 && dir(parts.at(-1)) ? dir(parts.pop()) : null
  const suffix = parts.length > 1 ? suffixOf(parts.at(-1)) : null
  if (suffix) parts.pop()
  const pre = parts.length > 1 && dir(parts[0]) ? dir(parts.shift()) : null
  const name = parts.join(' ')
  if (!/[A-Z]/.test(name) || !/^[A-Z0-9 '-]+$/.test(name) || parts.some(s => /^(?:N|S|E|W|NE|NW|SE|SW)$/.test(s)) ||
      /^(?:NA|N A|NO ADDRESS|NOT ASSIGNED|VACANT|UNNAMED)$/.test(name) ||
      (!suffix && parts.length > 1 && suffixOf(parts.at(-2)) && !/^(?:HWY|HIGHWAY|ROUTE|RTE|ROAD|RD)$/.test(parts.at(-2)))) {
    return null
  }
  return {
    street_number: number, street_name: name,
    street_pre_directional_text: pre, street_post_directional_text: post,
    street_suffix_type: suffix, unit_identifier: unit, route_number: null,
    city_name: city, postal_code: zip[1], plus_four_postal_code: zip[2] || null,
    county_name: 'Osceola', state_code: 'FL', country_code: 'US',
  }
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
// Join Clerk metadata to the actual stamped image before using its collateral.
function verifyDocument(captures, doc, pages) {
  const id = ' ' + doc.id;
  const instrument = String(doc.file_num).trim();
  const recorded = String(doc.rec_date).slice(0, 10);
  if (!/^\d+$/.test(String(doc.id)) || !/^\d+$/.test(instrument) || !/^MTG[123]?$/.test(doc.type) ||
      !Number.isSafeInteger(doc.doc_pages) || doc.doc_pages < 1 ||
      [doc.void_flag, doc.confid_flag, doc.no_img_on_web, doc.pv_no_img, doc.no_img_pv]
        .some(flag => /^(1|y|true)$/i.test(String(flag).trim())) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(recorded) || !Number.isFinite(Date.parse(recorded)) || new Date(recorded).toISOString().slice(0, 10) !== recorded ||
      (captures.request_identifier && captures.request_identifier !== instrument)) {
    return 'INVALID_MORTGAGE_INDEX';
  }
  for (const [name, path] of [['index-record', 'document'], ['document', 'pdf']]) {
    const matches = captures.captures.filter(c => c.name === name);
    const req = matches[0]?.request;
    if (matches.length !== 1 || req?.method !== 'POST' ||
        req.url !== 'https://officialrecords.osceolaclerk.org/BrowserView/api/' + path ||
        req.json?.ID !== id || (path === 'pdf' &&
          (req.json.StartPage !== ' 1' || req.json.Pages !== ' ' + Math.min(4, doc.doc_pages)))) {
      return 'MISMATCHED_CLERK_REQUEST';
    }
  }
  const [year, month, day] = recorded.split('-');
  const stamps = Object.values(textsOf([pages[0]]));
  if (!stamps.some(text => {
    const stamp = /\bCFN\S?\s*(\d+)\s+BK\s*(\d+)\s+PG\s*(\d+)\s+PAGE\s*1\s+OF\s+(\d+)\b/i.exec(text);
    return stamp && stamp[1] === instrument && stamp[2] === String(doc.book) &&
      stamp[3] === String(doc.page) && stamp[4] === String(doc.doc_pages) &&
      /Recorded in Osceola County[^\n]*?(\d{2}\/\d{2}\/\d{4})/i.exec(text)?.[1] === month + '/' + day + '/' + year;
  })) return 'INVALID_RECORDING_STAMP';
  for (const page of pages.slice(1)) {
    const refs = Object.values(textsOf([page])).map(text =>
      /\bCFN\S?\s*(\d+)\s+OFFICIAL RECORDS\b/i.exec(text)?.[1]).filter(Boolean);
    if (refs.length && !refs.includes(instrument)) return 'UNRELATED_CLERK_PAGE';
  }
}

function collateral(pages) {
  const parcels = new Set();
  const sites = new Map();
  for (const text of Object.values(textsOf(pages))) {
    // A state at the end of a page can be followed by the ZIP on the next.
    // Only bridge a stamped footer when that ZIP has the property label.
    const flat = text.replace(/(\b(?:FL|Florida))\s*\n[\s\S]{0,350}?\bCFN\S?\s*\d+[^\n]*\n\s*=== PAGE \d+ ===\s*(?=3\d{4}(?:-\d{4})?\s*,?\s*\W{0,4}Property Address)/gi, '$1 ')
      .replace(/=== PAGE \d+ ===|^CFN\S?\s*\d+.*$|^Recorded in Osceola County.*$/gim, ' ')
      .replace(/[[(|]\s*(?:Street|City|State|Zip Code)\s*[\])|]/gi, ' ')
      .replace(/\s+/g, ' ');
    const parcel = /\b(?:A\.?P\.?N\.?(?:\s*\/\s*Tax ID)?|PIN|(?:Tax\s*)?Parcel(?:\s*(?:ID|Identification))?|Property ID|Folio|Tax ID)(?:\s*(?:No\.?|Number))?\s*[#:. ]*R?(\d{2}-?\d{2}-?\d{2}-?[A-Z0-9]{4}-?[A-Z0-9]{4}-?[A-Z0-9]{4})\b/gi;
    for (const match of flat.matchAll(parcel)) {
      const id = match[1].replace(/-/g, '').toUpperCase();
      if (!/^0+$/.test(id)) parcels.add(id);
    }
    const clauses = [
      /\b(?:which\s+(?:currently\s+)?has the address of|property address\s*[:#]|(?:mortgaged property.{0,400}?|address is )commonly known as\s*:?)\s*(\d[^:;]{5,155}?\b(?:Florida|FL\.?)\s+3\d{4}(?:-\d{4})?)\b/gi,
      /(?:^|\n)\s*(\d[^\n:;]{5,130}?\b(?:Florida|FL\.?)\s+3\d{4}(?:-\d{4})?)\s*\[Property Address\]/gi,
    ];
    for (const [i, pattern] of clauses.entries()) {
      for (const match of (i ? text : flat).matchAll(pattern)) {
        const printed = match[1].trim();
        const tail = /[,\s]+(?:Florida|FL\.?)\s+(3\d{4}(?:-\d{4})?)$/i.exec(printed);
        if (!tail) continue;
        const left = printed.slice(0, tail.index).replace(/[›»]/g, ',').replace(/\s+/g, ' ').trim().replace(/[, _]+$/, '');
        let at = left.lastIndexOf(',');
        if (at < 0) {
          const words = left.split(' ');
          const end = words.findLastIndex((w, j) => j >= 2 && suffixOf(w) &&
            !(w.toUpperCase() === 'ST' && /^CLOUD$/i.test(words[j+1])));
          if (end < 2) continue;
          let split = end + 1;
          if (/^(?:N|S|E|W|NE|NW|SE|SW)$/i.test(words[split])) split++;
          if (/^(?:UNIT|APT|STE|SUITE|#|LOT|BLDG)$/i.test(words[split])) split += 2;
          else if (/^#?\d+[A-Z]?$/i.test(words[split])) split++;
          at = words.slice(0, split).join(' ').length;
        }
        // One engine can misread the address the other read well, such as a
        // "[City]" caption read as "[Cily)" and kept as "2 SAMPLE WAY, SAMPLETOWN [CILY)".
        // Skip a reading that is not a valid address when another reading is valid.
        const site = address({ SitusStreet: left.slice(0, at).replace(/,/g, ' '),
          situsCity: left.slice(at + 1), situsZip: tail[1] });
        if (!site) continue;
        sites.set(JSON.stringify(site), { site, printed });
      }
    }
  }
  if (sites.size !== 1 || parcels.size > 1) return null;
  return { ...sites.values().next().value, parcel_id: [...parcels][0] };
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
function parseCapture(text) {
  try {
    return JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship, reject }) {
  const doc = parseCapture(await readCapture('index-record'));
  if (!doc || !Number.isSafeInteger(doc.doc_pages) || doc.doc_pages < 1 ||
      [doc.direct_parties, doc.reverse_parties].some(list => Array.isArray(list) && list.some(p => typeof p !== 'string'))) {
    return reject('INVALID_MORTGAGE_INDEX');
  }
  const instrumentNumber = String(doc.file_num ?? '').trim();
  const recordDate = String(doc.rec_date).slice(0, 10);
  const pages = ocr(readCaptureBytes('document'), { engines: true, pages: 4 });
  const texts = pages.map(p => p.tesseract ? { vision: p.tesseract } : p);
  if (!texts.length || texts.length !== Math.min(4, doc.doc_pages)) return reject('INCOMPLETE_MORTGAGE_PDF');
  const issue = verifyDocument(input.captures, doc, texts);
  if (issue) return reject(issue);
  const opening = texts.slice(0, 4);
  const evidence = collateral(texts);
  if (!evidence) return reject('MISSING_OR_AMBIGUOUS_COLLATERAL');
  const { site, printed, parcel_id } = evidence;
  const readings = Object.values(textsOf(opening)).map(extract);
  const fields = {};
  for (const key of Object.keys(readings[0])) {
    const values = new Set(readings.map(r => r[key]).filter(v => v != null));
    if (key !== 'amounts' && values.size === 1) fields[key] = [...values][0];
  }
  if (!fields.note_date || fields.note_date > recordDate) fields.note_date = null;
  if (!fields.maturity_date || fields.maturity_date <= recordDate) fields.maturity_date = null;
  const principals = new Set(readings.flatMap(r => r.amounts));
  if (!principals.size) return reject('MISSING_PRINCIPAL');
  const [principal] = principals;
  if (principals.size !== 1 || (doc.consid_1 > 0 && principal !== Number(doc.consid_1))) {
    return reject('CONFLICTING_PRINCIPAL');
  }
  fields.loan_amount = principal;
  fields.note_amount = principal;
  // Count only when every indexed mortgagor appears in the borrower definition.
  if (doc.direct_label === 'MORTGAGOR' && Array.isArray(doc.direct_parties) && doc.direct_parties.length) {
    const names = new Set(doc.direct_parties.map(s => s.trim().toUpperCase()));
    const defined = Object.values(textsOf(opening)).some(text => {
      const clause = /\(A\)\s*\W*Borrower\W+is\s+(.{2,250}?)\s*(?:currently resid|Borrower is|\(B\))/i
        .exec(text.replace(/\s+/g, ' '))?.[1];
      if (!clause) return false;
      const tokens = clause.toUpperCase().match(/[A-Z]+/g) || [];
      return [...names].every(name => {
        const parts = name.split(/\s+/);
        return parts.length >= 2 && parts.every(p => tokens.includes(p));
      }) && clause.split(/\band\b/i).length === names.size;
    });
    if (defined) fields.borrower_count = names.size;
  }
  const loan = toLoan({ ...fields, property_address: printed, instrumentNumber, recordDate }, '12097');
  securedNote(texts, loan);
  const riders = Object.values(textsOf(texts.slice(4))).join(' ').replace(/\s+/g, ' ');
  if (/\bthis (?:planned unit development|PUD) rider\b/i.test(riders)) {
    loan.planned_unit_development_rider_indicator = true;
  }
  if (/\bthis condominium rider\b/i.test(riders)) loan.condominium_rider_indicator = true;
  if (/\bthis adjustable rate rider\b/i.test(riders)) loan.interest_rate_type = 'Adjustable';
  if (/\bthis second home rider\b/i.test(riders)) loan.occupancy = 'SecondHome';
  if (/\bthis prepayment (?:penalty|fee) rider\b/i.test(riders)) loan.prepayment_penalty_indicator = true;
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
  await writeJson('normalized_address', site);
  await writeRelationship({
    type: 'loan_has_address',
    name: 'loan_has_address',
    from: 'loan',
    to: 'normalized_address',
  });
  const strap = parcel_id;
  if (strap) {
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
    if (!index && strap) refs.push(['parcel', 'parcel']);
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
