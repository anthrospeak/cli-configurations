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
];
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
  const month = MONTHS.findIndex((m) => word === m || word === m.slice(0, 3));
  const [day, year] = [Number(m[2]), Number(m[3])];
  if (month < 0 || day < 1 || day > 31 || year < 1900 || year > 2100) return null;
  const date = new Date(Date.UTC(year, month, day));
  return date.getUTCDate() === day ? date.toISOString().slice(0, 10) : null;
}
function creditFacility(text) {
  return /\b(?:HELOC|line of credit|credit (?:line|limit)|revolving (?:credit|line)|open end (?:line|credit)|maximum (?:principal|credit|indebtedness)|reverse mortgage)\b/i.test(
    text.replace(/[\s‐‑–—-]+/g, ' '),
  );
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
  return null;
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
function address([num, dir, name, suffix, unit], city, zip, state = 'CO', county = 'Broomfield') {
  const types = {
    DR: 'Dr',
    WAY: 'Way',
    ST: 'St',
    AVE: 'Ave',
    RD: 'Rd',
    CIR: 'Cir',
    CT: 'Ct',
    BLVD: 'Blvd',
    LN: 'Ln',
    PL: 'Pl',
    PKWY: 'Pkwy',
    TRL: 'Trl',
    LOOP: 'Loop',
    PT: 'Pt',
    RUN: 'Run',
    HWY: 'Hwy',
    TER: 'Ter',
    AV: 'Ave',
    WY: 'Way',
  };
  check(
    /^[1-9]\d*[A-Z]?$/.test(num) &&
      /^(N|S|E|W|NE|NW|SE|SW)?$/.test(dir) &&
      /^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) &&
      /[A-Z]/.test(name) &&
      (!suffix || types[suffix]) &&
      /^[A-Z][A-Z '-]+$/.test(city || '') &&
      (!unit || /^#?[A-Z0-9-]+$/.test(unit)) &&
      (!zip || /^(?!00000)\d{5}(-\d{4})?$/.test(zip)) &&
      !/\b(?:UNKNOWN|UNASSIGNED|UNNAMED|TBD|NONE|NULL|VACANT|NO ADDRESS|NO SITUS|NOT ASSIGNED|UNAVAILABLE|UNIT|STE|APT|LOT|SUITE)\b/.test(
        [name, city, unit].join(' '),
      ),
    'Missing or ambiguous address',
  );
  return {
    country_code: 'US',
    state_code: state,
    county_name: county || undefined,
    city_name: city,
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    street_number: num,
    street_name: name,
    street_suffix_type: types[suffix] || null,
    street_pre_directional_text: dir || null,
    street_post_directional_text: null,
    unit_identifier: unit?.replace(/^#/, '') || null,
    route_number: null,
  };
}
function check(ok, msg) {
  if (!ok) throw Error(msg);
}
function principal(texts) {
  const values = new Set(),
    written = new Set();
  for (const t of texts) {
    check((t.match(/signed the Note to pay Lender/gi) || []).length <= 1, 'Repeated principal clause');
    check(
      !creditFacility(t) && !/maximum loan amount|credit agreement|not to exceed|credit limit/i.test(t),
      'Credit facility or limit',
    );
    for (const m of t.matchAll(
      /(?:signed the Note to pay Lender|Borrower owes Lender|principal (?:sum|amount)|Note Amount)\b(.{1,310}?)(?= plus interest|with interest|$)/gi,
    )) {
      const clause = m[1];
      const dollars = [...clause.matchAll(/\$\s*((?:\d{1,3}(?:,\s*\d{3})+|\d+)\s*\.\s*\d{2})(?!\d)/g)];
      check(dollars.length === 1, 'Missing or conflicting principal');
      const numeric = Number(dollars[0][1].replace(/[^0-9]/g, '')) / 100;
      check(numeric > 0, 'Invalid principal');
      values.add(numeric);
      const words = amountInWords(clause);
      if (words) written.add(words);
    }
  }
  check(
    values.size === 1 && written.size === 1 && written.has([...values][0]),
    'Unconfirmed or conflicting principal',
  );
  return [...values][0];
}
function collateral(t) {
  check(
    (t.match(/which currently has the address of/gi) || []).length === 1,
    'Ambiguous property clause',
  );
  const matches = [
    ...t.matchAll(
      /which currently has the address of (.{5,165}?,\s*[A-Z '-]+,\s*(?:Colorado|CO)\s+\d{5}(?:-\d{4})?)(?![\d-])[^0-9]{0,12}Property(?: | COLORADO.Single Family.{1,250}?Page 4 of \d+ \d+ )Address/gi,
    ),
  ];
  check(matches.length === 1, 'Expected one recorded collateral address');
  const printed = matches[0][1],
    line = printed.toUpperCase();
  const m =
    /^([1-9]\d*) (?:(N|S|E|W|NE|NW|SE|SW) )?([A-Z0-9][A-Z0-9' .-]*?)(?:,? (?:UNIT |APT |STE |#)([A-Z0-9-]+))?, ([A-Z '-]+), (?:COLORADO|CO) (\d{5}(?:-\d{4})?)$/.exec(
      line,
    );
  check(m, 'Unrecognized property street');
  const suffixes = {
    DRIVE: 'DR',
    STREET: 'ST',
    LANE: 'LN',
    COURT: 'CT',
    AVENUE: 'AVE',
    ROAD: 'RD',
    BOULEVARD: 'BLVD',
    CIRCLE: 'CIR',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    TRAIL: 'TRL',
    TERRACE: 'TER',
  };
  const tokens = m[3].split(' ');
  const last = tokens.at(-1);
  const suffix =
    suffixes[last] ||
    (/^(?:DR|ST|LN|CT|AVE|RD|BLVD|CIR|PL|PKWY|TRL|TER|WAY|LOOP|PT|RUN|HWY)$/.test(last) ? last : '');
  if (suffix) tokens.pop();
  check(
    tokens.length &&
      !/^0+$/.test(m[6].slice(0, 5)) &&
      !/\b(?:BLDG|BUILDING|FLOOR|RM|SPACE|NO SITE|C\/O|SUITE)\b/.test(line),
    'Unclear unit or street',
  );
  return {
    printed,
    site: address([m[1], m[2] || '', tokens.join(' '), suffix, m[4] || ''], m[5], m[6]),
  };
}
function parties(t) {
  const match = /\(A\) ["“']?Borrower["”']? is (.{2,260}?)\.? Borrower is the trustor/i.exec(t);
  if (!match) return [];
  const clause = match[1].split(/, currently residing at /i)[0];
  if (/\b(?:TRUST|TRUSTEE|ESTATE|AS AGENT|SUCCESSOR|NOMINEE)\b/i.test(clause)) return [];
  if (/^[A-Z0-9 .,'-]+\b(?:LLC|INC|LTD|CORPORATION)\.?$/i.test(clause) && !/\bAND\b/i.test(clause))
    return [{ kind: 'company', data: { name: clause, sunbiz_document_number: null } }];
  const names = clause
    .replace(
      /[,;] (?:AS )?(?:JOINT TENANTS|TENANTS IN SEVERALTY|HUSBAND AND WIFE|AN? (?:UNMARRIED|SINGLE|MARRIED) (?:MAN|WOMAN))$/i,
      '',
    )
    .split(/ and /i);
  if (
    names.some(
      (n) =>
        !/^([A-Z'-]+) (?:[A-Z'-]+\.? )?[A-Z'-]+$/i.test(n) ||
        /\b(?:LLC|INC|COMPANY|BANK|CORP|JR|SR|III|II|IV|TENANTS|WIFE|HUSBAND)\b/i.test(n),
    )
  )
    return [];
  return names.map((n) => {
    const a = n
      .replace(/\./g, '')
      .split(' ')
      .map((v) => v.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()));
    return {
      kind: 'person',
      data: {
        first_name: a[0],
        last_name: a.at(-1),
        middle_name: a.length === 3 ? a[1] : null,
        birth_date: null,
        prefix_name: null,
        suffix_name: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    };
  });
}
function rider(texts, label) {
  const marks = new Set();
  for (const t of texts) {
    const table = /check box as applicable.{0,320}?(?=\(G\))/i.exec(t)?.[0];
    if (!table) continue;
    const mark = new RegExp('(?:^| )([^ ]+) ' + label + ' Rider', 'i').exec(table)?.[1];
    if (/^(?:X|☒|☑|✓|✔|\[X\])$/i.test(mark || '')) marks.add(true);
    if (/^(?:☐|□)$/.test(mark || '')) marks.add(false);
    // Vision reads the crossed box between the two labels as & on Form 3006.
    if (
      label === 'Planned Unit Development' &&
      /1-4 Family Rider & Planned Unit Development Rider/.test(table)
    )
      marks.add(true);
    if (label === 'Condominium' && /Adjustable Rate Rider [•-] Condominium Rider [•-] Other/.test(table))
      marks.add(false);
  }
  check(marks.size <= 1, 'Conflicting rider marks');
  return [...marks][0] ?? null;
}
async function mapPreparedRecord({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    pdf = captures[0],
    req = pdf?.request,
    q = req?.multiValueQueryString;
  const id = /^recording-(\d{10})-(\d{4}-\d\d-\d\d)$/.exec(pdf?.name);
  check(
    captures.length === 1 &&
      pdf.type === 'pdf' &&
      id &&
      req.method === 'GET' &&
      req.url === 'https://egov.broomfield.org/recorder/eagleweb/downloads/' + id[1] &&
      Object.keys(q).length === 4 &&
      /^DOC(?:\d+S\d+|C\d+)$/.test(q.parent.join()) &&
      q.id.join() === q.parent[0] + '.A0' &&
      q.preview.join() === 'false' &&
      q.noredirect.join() === 'true',
    'Expected one original recorded instrument',
  );
  const pages = ocr(readCaptureBytes(pdf.name), { pages: 4, engines: true });
  const primary = pages.map((p) => p.vision || p.tesseract || p.livetext || '');
  const count = Number(/Total Pages:\s*(\d+)/i.exec(primary[0].slice(0, 300))?.[1]);
  check(count > 0 && pages.length === Math.min(4, count), 'Missing recorded pages');
  for (const [i, page] of primary.entries()) {
    const stamp = /\b(\d{10}) DT (\d\d)\/(\d\d)\/(\d{4})\b/.exec(page.slice(0, 175));
    check(
      stamp &&
        stamp[1] === id[1] &&
        stamp[4] + '-' + stamp[2] + '-' + stamp[3] === id[2] &&
        (!i || page.slice(0, 160).includes('Page ' + (i + 1) + ' of ' + count)),
      'Conflicting recording stamp or page sequence',
    );
  }
  const flat = primary.join(' ').replace(/\s+/g, ' ');
  const texts = [flat];
  if (pages.every((p) => p.livetext && p.vision))
    texts.push(
      pages
        .map((p) => p.livetext)
        .join(' ')
        .replace(/\s+/g, ' '),
    );
  check(
    /DEED OF TRUST/i.test(primary[0]) &&
      /Borrower is the trustor/i.test(flat) &&
      /irrevocably grants and conveys to Trustee/i.test(flat) &&
      /property located in the COUNTY of BROOMFIELD/i.test(flat) &&
      /COLORADO.Single Family.*Form 3006/i.test(flat),
    'Unsupported deed of trust',
  );
  const amount = principal(texts);
  const { printed, site } = collateral(flat);
  for (const alt of texts.slice(1)) {
    if (/which currently has the address of/i.test(alt))
      check(
        JSON.stringify(collateral(alt).site) === JSON.stringify(site),
        'Conflicting collateral addresses',
      );
  }
  function unique(pattern, convert, label) {
    const values = new Set(
      texts.flatMap((t) => [...t.matchAll(pattern)].map((m) => convert(m[1])).filter(Boolean)),
    );
    check(values.size <= 1, 'Conflicting ' + label);
    return [...values][0] || null;
  }
  const note = unique(/promissory note dated (.{8,23})/gi, parseDate, 'note date');
  const end = unique(/debt in full not later than (.{8,23})/gi, parseDate, 'maturity');
  check((!note || note <= id[2]) && (!end || end > (note || id[2])), 'Inconsistent maturity');
  const min = unique(/\bMIN[: ]+([0-9-]{18,20})\b/g, (v) => v.replace(/-/g, ''), 'MERS MIN');
  const pin = unique(
    /\b(?:Parcel ID Number|PIN|APN)\s*[:#]?\s*(\d{4}-?\d{3}-?\d{2}-?\d{3})(?![\d-])/gi,
    (v) => v.replace(/-/g, ''),
    'parcel',
  );
  check(!/\d{12}\s*(?:,|&|and)\s*\d{12}/i.test(flat), 'Multiple parcels');
  const people = parties(flat);
  const lender = unique(
    /\(B\) ["“']?Lender["”']? is (.{2,120}?)[.,] Lender is a/gi,
    (v) => {
      if (/, (?:LIC|ILC)$/i.test(v)) return null;
      return v.replace(/\. COM\b/gi, '.COM');
    },
    'lender',
  );
  const trustee = /\(C\) ["“']?Trustee. is the (Public Trustee of Broomfield County, Colorado)/i.exec(
    flat,
  )?.[1];
  const loan = {
    loan_identifier: '08014:' + id[1],
    recording_date: id[2],
    loan_amount: amount,
    note_amount: amount,
    borrower_count: people.length || null,
    note_date: note,
    end_date: end,
    loan_term_months: null,
    loan_closing_date: null,
    property_address_as_written: printed,
    mers_mortgage_identification_number: min?.length === 18 && luhn(min) ? min : null,
    lender_name: lender,
    trustee_name: trustee || null,
    loan_purpose_type: /\bpurchase money\b/i.test(flat) ? 'Purchase' : null,
    lien_priority_type: null,
    mortgage_type: /\bFHA Case (?:No|Number)/i.test(flat) ? 'Fha' : null,
    note_rate_percent: null,
    prepayment_penalty_indicator: null,
    interest_rate_type: rider(texts, 'Adjustable Rate') ? 'Adjustable' : null,
    condominium_rider_indicator: rider(texts, 'Condominium'),
    planned_unit_development_rider_indicator: rider(texts, 'Planned Unit Development'),
    occupancy: rider(texts, 'Second Home') ? 'SecondHome' : null,
  };
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to });
  await writeJson('source_http_request', req);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[pdf.name],
  );
  async function entity(kind, data, key = kind) {
    await writeJson(key, data);
    await link(kind + '_has_source_http_request', key, 'source_http_request');
  }
  await entity('loan', loan);
  await entity('normalized_address', site);
  await link('loan_has_address', 'loan', 'normalized_address');
  await entity('deed', { instrument_number: id[1], deed_type: 'Deed of Trust' });
  await link('loan_has_deed', 'loan', 'deed');
  if (pin) {
    await entity('parcel', { parcel_identifier: pin });
    await link('parcel_has_loan', 'parcel', 'loan');
  }
  for (const [i, { kind, data }] of people.entries()) {
    const key = kind + '_' + (i + 1);
    await entity(kind, data, key);
    await link(kind + '_has_loan', key, 'loan');
  }
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}
