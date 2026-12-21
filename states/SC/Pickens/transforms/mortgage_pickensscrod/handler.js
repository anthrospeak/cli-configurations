import { load } from 'cheerio';
const base = 'https://www.pickensscrod.us/AcclaimWeb/';
function iso(value) {
  const [m, d, y] = value.split('/');
  return [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-');
}
function detail($) {
  $('script,style').remove();
  const t = $('body').text().replace(/\s+/g, ' ');
  const m = t.match(
    /Record Date:\s*(\d+\/\d+\/\d{4}) Book Type:\s*MTG - MORTGAGE Book \/ Page:\s*(\d+\/\d+) Instrument Number:\s*(\d+) Map #:\s*Number Of Pages:\s*(\d+) Doc Type:\s*MTG - MORTGAGE Mortgagor:/i,
  );
  const id = $('#hdnTransactionItemId').val(),
    instrument = $('#hdnInstrumentNumber').val();
  if (
    !m ||
    m[3] !== instrument ||
    !/^\d+$/.test(id) ||
    !/^\d+$/.test(instrument) ||
    !(Number(m[4]) > 0)
  )
    throw invalidSourceRecord;
  return {
    id,
    instrument,
    recorded: iso(m[1]),
    book_page: m[2],
    pages: Number(m[4]),
    text: t,
  };
}
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ');
function check(ok, why) {
  if (!ok) throw Error(why);
}
const pin = (value) =>
  typeof value === 'string' && /^(?!0000)\d{4}-\d{2}-\d{2}-\d{4}$/.test(value);
function supportedPlace(city, zip) {
  const places = {
    CENTRAL: ['29630'],
    CLEMSON: ['29631', '29634'],
    CLEVELAND: ['29635'],
    EASLEY: ['29640', '29642'],
    GREENVILLE: ['29611'],
    LIBERTY: ['29657'],
    MARIETTA: ['29661'],
    NORRIS: ['29667'],
    PENDLETON: ['29670'],
    PICKENS: ['29671'],
    POWDERSVILLE: ['29642'],
    'SIX MILE': ['29682'],
    SUNSET: ['29685'],
  };
  return Object.hasOwn(places, city) && places[city].includes(zip);
}
const invalid =
  /\b(?:INVALID|MASKED|CONFIDENTIAL|NOT DISCLOSED|NOT ASSIGNED|UNDISCLOSED|WITHHELD|NO LOCATION|REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'SC') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:SC |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:SC |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street)
    .toUpperCase()
    .replace(/\.(?= |$)/g, '');
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit)
    throw invalidSourceRecord;
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw invalidSourceRecord;
  if (a.property_type === 'condo' && !unit && !inline)
    throw invalidSourceRecord;
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city).toUpperCase(),
      a.zip,
      a.state,
    ),
    county_name: 'Pickens',
  };
}

function unique(values, label, optional = false) {
  const found = [...new Set(values.filter((v) => v != null))];
  if (found.length > 1 || (!optional && !found.length))
    throw Error('Missing or conflicting ' + label);
  return found[0] ?? null;
}
function date(value) {
  const [, month, day, year] =
    value.match(/^([A-Za-z]+) (\d{1,2}), (\d{4})$/) || [];
  const m =
    'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'
      .split(' ')
      .indexOf(month?.toUpperCase()) + 1;
  const result = [year, String(m).padStart(2, '0'), day?.padStart(2, '0')].join(
    '-',
  );
  if (!m || new Date(result).toISOString().slice(0, 10) !== result)
    throw invalidSourceRecord;
  return result;
}
// Validate the printed dollar amount against the spelled-out obligation, including cents.
function words(n) {
  const ones =
    'ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN'.split(
      ' ',
    );
  if (n < 20) return ones[n];
  for (const [scale, unit] of [
    [1000000, 'MILLION'],
    [1000, 'THOUSAND'],
    [100, 'HUNDRED'],
  ]) {
    if (n >= scale)
      return (
        words(Math.floor(n / scale)) +
        unit +
        (n % scale ? words(n % scale) : '')
      );
  }
  return (
    'ZERO TEN TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY'.split(' ')[
      Math.floor(n / 10)
    ] + (n % 10 ? ones[n % 10] : '')
  );
}
function parties($, text) {
  const indexed = $('.detailLabel')
    .filter((_, el) => clean($(el).text()) === 'Mortgagor:')
    .next('.listDocDetails')
    .find('span')
    .map((_, el) => clean($(el).text()).toUpperCase())
    .get();
  const clause = text
    .match(
      /\bBorrower["']? is (.{2,320}?) (?:currently residing|with (?:an )?address of|Borrower is the mortgagor)/i,
    )?.[1]
    ?.toUpperCase();
  if (!clause || !indexed.length) return [];
  const compact = (s) => s.replace(/[^A-Z0-9]/g, '');
  const corporate = clause.replace(
    /, (?:A|AN) (?:LIMITED LIABILITY COMPANY|CORPORATION|LIMITED PARTNERSHIP)\.?$/,
    '',
  );
  if (
    indexed.length === 1 &&
    /\b(?:LLC|INC|CORP|LLP|LP)\.?$/.test(indexed[0]) &&
    compact(indexed[0]) === compact(corporate)
  )
    return [{ name: indexed[0], sunbiz_document_number: null }];
  if (/\b(?:LLC|CORP|INC|LLP|LP)\b/.test(corporate))
    throw Error('Conflicting corporate borrower');
  const proper = (s) =>
    s ? s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()) : null;
  const people = [];
  if (/AS TRUSTEES? OF|\bTRUST\b/.test(clause)) return [];
  for (const indexedName of indexed) {
    const name =
      indexed.length > 1 ? indexedName.replace(/ ET AL$/, '') : indexedName;
    const m = /^([A-Z'-]+),? +([A-Z'-]+)(?: ([A-Z'-]+)\.?)?$/.exec(name);
    if (!m || /\b(?:LLC|INC|CORP|TRUST|BANK|TRUSTEE|LP|LLP|LTD)\b/.test(name))
      return [];
    if (
      !m[3] &&
      indexed.some(
        (v) =>
          v.startsWith(name + ' ') &&
          clause.includes(v.slice(m[1].length + 1) + ' ' + m[1]),
      )
    )
      continue;
    const full = [m[2], m[3], m[1]].filter(Boolean).join(' ');
    if (!(' ' + clause.replace(/[.,]/g, '') + ' ').includes(' ' + full + ' '))
      return [];
    people.push({
      first_name: proper(m[2]),
      last_name: proper(m[1]),
      middle_name: proper(m[3]),
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    });
  }
  return people;
}
function collateral(text) {
  const locations = [
    ...text.matchAll(
      /which (?:currently )?has the address of (.{1,170}?)\s*\(["'*#I ]*Proper[tl]y Address/gi,
    ),
  ];
  check(
    locations.length === 1,
    'No unique collateral address within pages 1-4',
  );
  const raw = clean(
    locations[0][1]
      .replace(/\[Street\]\s*\[City[)\]]/gi, '')
      .replace(/ *\[Street\] */gi, ', ')
      .replace(/ • /g, ', ')
      .replace(/ +,/g, ','),
  );
  const m = raw.match(
    /^([^,]+), ([A-Z .'-]+),? (?:SOUTH CAROLINA|SC) (296\d\d)(?:-(\d{4}))?$/i,
  );
  check(
    m && supportedPlace(m[2].toUpperCase(), m[3]),
    'Missing or inconsistent collateral locality',
  );
  const address = siteOf({
    street: m[1],
    city: m[2],
    zip: m[3] + (m[4] ? '-' + m[4] : ''),
    state: 'SC',
  });
  for (const match of text.matchAll(
    /\b(?:CONDOMINIUM UNIT|APARTMENT NO\.|UNIT NO\.)\s*#?([A-Z0-9-]+)\b/gi,
  ))
    check(
      match[1].toUpperCase() === address.unit_identifier,
      'Conflicting collateral unit',
    );
  for (const match of text.matchAll(
    /Property Address:\s*(.{1,120}?\b\d{5}(?:-\d{4})?)\b/gi,
  ))
    check(
      match[1].toUpperCase() === raw.toUpperCase(),
      'Conflicting collateral',
    );
  return { address, raw };
}
function principal(text, others) {
  check(
    !/credit (?:line|limit)|line of credit|open.end mortgage|reverse mortgage|maximum (?:amount of (?:principal|indebtedness)|lien|principal)|future advance mortgage|cross.collateral|modification of mortgage/i.test(
      text,
    ),
    'Unsupported credit instrument',
  );
  if (/Borrower who signed the Note to pay Lender/i.test(text))
    check(
      /Note evidences the legal obligation of .{0,530}Borrower who signed the Note to pay Lender/i.test(
        text,
      ),
      'Missing note obligation across page break',
    );
  const clauses = [
    ...text.matchAll(
      /(?:Borrower who signed i?the Note to pay Lender|The Note states that Borrower owes Lender) (.{1,350}?)Dollars \(?U\.S\.\s*\$\s*([0-9, ]+\. *\d\d)\s*\) plus interest/gi,
    ),
  ];
  check(clauses.length === 1, 'Missing or multiple principal clauses');
  const spelled = clauses[0][1].match(/^([A-Z -]+) AND (NO|\d\d)\/100\b/i);
  const digits = clauses[0][2].replaceAll(' ', '');
  check(
    spelled && /^(?:\d+|\d{1,3}(?:,\d{3})+)\.\d\d$/.test(digits),
    'Unclear note amount',
  );
  const amount = Number(digits.replaceAll(',', ''));
  // One OCR engine can fuse or misread a word. Allow a single non-numeric
  // OCR error only if another engine reads both the exact words and the same dollars.
  check(amount > 0 && amount < 1e9, 'Principal out of range');
  const expected = words(Math.floor(amount));
  const printed = spelled[1].toUpperCase().replace(/[ -]/g, '');
  const corroborated =
    printed.length === expected.length &&
    [...printed].filter((c, i) => c !== expected[i]).length === 1 &&
    /[^ADEFGHILMNORSTUVWXYZ]/.test(printed) &&
    others.some((t) => {
      const compact = t.toUpperCase().replace(/[ *,-]/g, '');
      return compact.includes(
        expected +
          'AND' +
          spelled[2].toUpperCase() +
          '/100DOLLARS(U.S.$' +
          digits.replaceAll(',', '') +
          ')',
      );
    });
  check(
    (printed === expected || corroborated) &&
      (spelled[2].toUpperCase() === 'NO' ? '00' : spelled[2]) ===
        digits.slice(-2),
    'Conflicting written principal',
  );
  for (const m of text
    .replace(/Fee:\s*\$[\d,.]+/gi, '')
    .matchAll(/\$\s*([\d,]+(?:\s*,\s*\d+)*\s*\.\s*\d\d)/g))
    check(
      Number(m[1].replace(/[, ]/g, '')) === amount,
      'Conflicting dollar amounts',
    );
  return amount;
}
// The forgivable-loan form states indebtedness directly, without a
// words-and-digits pair. Require independent OCR agreement on both facts.
function assisted($, readings, row) {
  const text = readings[0].join(' ');
  check(
    readings.length >= 2 &&
      /Note of even date herewith/i.test(text) &&
      /Mortgage will expire five years from the date hereof/i.test(text) &&
      /must occupy.{1,100}principal residence/i.test(text),
    'Unconfirmed FLP terms',
  );
  check(
    !/Property Address:|CONDOMINIUM UNIT|APARTMENT NO\.|UNIT NO\./i.test(text),
    'Unexpected additional FLP address',
  );
  const stamp = text.match(
    /funds is made on (\d+\/\d+\/\d{4}) \(the .Closing Date/i,
  );
  const note = stamp && iso(stamp[1]);
  check(
    note &&
      note <= row.recorded &&
      new Date(note).toISOString().startsWith(note),
    'Invalid FLP date',
  );
  const end = String(+note.slice(0, 4) + 5) + note.slice(4);
  check(new Date(end).toISOString().startsWith(end), 'Unclear FLP expiration');
  const parsed = readings.map((r) => {
    const t = r.join(' ');
    const ms = [
      ...t.matchAll(
        /indebted to the Lender in the amount of \$ *([0-9,]+\.\d{2}) that financed the purchase of the FLP Assisted Unit/gi,
      ),
    ];
    const sites = [
      ...t.matchAll(
        /FLP Assisted Unit Address: ([^,]+), *([A-Za-z ]+), *SC (296\d\d) TO HAVE AND TO HOLD/gi,
      ),
    ];
    check(
      ms.length === 1 &&
        sites.length === 1 &&
        !/line of credit|credit limit|maximum principal/i.test(t),
      'Missing FLP evidence',
    );
    const amount = Number(ms[0][1].replaceAll(',', ''));
    check(
      amount > 0 &&
        amount < 1e9 &&
        /^(?:\d+|\d{1,3}(?:,\d{3})+)\.\d\d$/.test(ms[0][1]),
      'Unclear FLP amount',
    );
    for (const m of t
      .replace(/Fee:\s*\$[\d,.]+/gi, '')
      .matchAll(/\$\s*([\d,]+\.\d\d)/g))
      check(
        Number(m[1].replaceAll(',', '')) === amount,
        'Conflicting FLP amount',
      );
    const [, street, city, zip] = sites[0];
    check(supportedPlace(city.toUpperCase(), zip), 'Inconsistent FLP locality');
    const address = siteOf({ street, city, zip, state: 'SC' });
    return { address, amount };
  });
  check(
    parsed.every((v) => JSON.stringify(v) === JSON.stringify(parsed[0])),
    'Conflicting FLP readings',
  );
  const { amount, address } = parsed[0];
  const raw = text.match(
    /FLP Assisted Unit Address: (.+?) TO HAVE AND TO HOLD/i,
  )[1];
  const indexed = (role) =>
    $('.detailLabel')
      .filter((_, el) => clean($(el).text()) === role + ':')
      .next()
      .find('span')
      .map((_, el) => clean($(el).text()))
      .get();
  const lenders = indexed('Mortgagee');
  const compact = (v) => v.replace(/[^a-z0-9]/gi, '').toUpperCase();
  check(
    lenders.length === 1 &&
      readings.every((r) =>
        compact(r.join(' ')).includes(
          compact(lenders[0]) + 'FORGIVABLELOANPROGRAMSUBORDINATEMORTGAGE',
        ),
      ),
    'Unverified FLP lender',
  );
  const person = text.match(
    /Closing Date.{0,6} by ([A-Za-z'-]+) ([A-Za-z'-]+) ([A-Za-z'-]+), (?:his|her) heirs and assigns \(the "Borrower"\)/i,
  );
  check(
    person &&
      indexed('Mortgagor').includes(
        [person[3], person[1], person[2]].join(' ').toUpperCase(),
      ),
    'Unconfirmed FLP borrower',
  );
  return {
    location: { address, raw },
    borrowers: [
      {
        first_name: person[1],
        middle_name: person[2],
        last_name: person[3],
        prefix_name: null,
        suffix_name: null,
        birth_date: null,
        us_citizenship_status: null,
        veteran_status: null,
      },
    ],
    loan: {
      loan_identifier: '45077:' + row.instrument,
      loan_amount: amount,
      note_amount: amount,
      note_date: note,
      end_date: end,
      recording_date: row.recorded,
      lender_name: lenders[0],
      trustee_name: null,
      borrower_count: 1,
      property_address_as_written: raw,
      mers_mortgage_identification_number: null,
      planned_unit_development_rider_indicator: null,
      condominium_rider_indicator: null,
      prepayment_penalty_indicator: null,
      interest_rate_type: null,
      occupancy: 'PrimaryResidence',
      mortgage_type: null,
      loan_term_months: 60,
      loan_closing_date: note,
      loan_purpose_type: 'Purchase',
      note_rate_percent: null,
      lien_priority_type: null,
    },
  };
}
async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  const $ = load(await readCapture('detail'));
  const row = detail($),
    id = row.id;
  const requests = new Map(
    input.captures.captures.map((c) => [c.name, c.request]),
  );
  check(
    input.captures.captures.length === 2 &&
      input.captures.request_identifier === id &&
      input.captures.sourceUrl === requests.get('detail')?.url &&
      requests.get('detail')?.url ===
        base + 'Details/documentdetails/' + id + '/0/0/0' &&
      requests.get('instrument')?.url ===
        base + 'Image/DocumentPdfAllPages/' + id &&
      [...requests.values()].every(
        (r) =>
          Object.keys(r).sort().join() === 'method,url' && r.method === 'GET',
      ),
    'Mismatched mortgage requests',
  );
  const pages = ocr(readCaptureBytes('instrument'), {
    pages: 4,
    engines: true,
  });
  check(pages.length === Math.min(4, row.pages), 'Missing scanned page');
  const readings = ['tesseract', 'vision', 'livetext']
    .filter((k) => pages.every((p) => p[k]?.trim()))
    .map((k) =>
      pages.map((p) => clean(p[k]).replace(/[“”]/g, '"').replace(/[’‘]/g, "'")),
    );
  check(readings.length, 'No complete OCR');
  const [book, page] = row.book_page.split('/');
  // Require a complete, independently legible instrument in the primary
  // OCR. Live Text often loses the first stamp but can read rider checks.
  const lines = readings[0];
  const text = lines.join(' ');
  check(
    !/revolving credit|line of credit|maximum principal|credit limit|open.end credit|not to exceed|sum of up to/i.test(
      text,
    ),
    'Unallocated or maximum credit is not principal',
  );
  check(
    /\bMORTGAGE\b/i.test(text) &&
      /TRANSFER OF RIGHTS IN THE PROPERTY/i.test(text) &&
      /PICKENS COUNTY, SC/i.test(text),
    'Missing original Pickens mortgage',
  );
  for (const [i, line] of lines.entries()) {
    const stamp = line.match(
      /^Inst(?:rument)?\s*#\s*(\d+)\s+(?:DocType:\s*MTG Page (\d+) of (\d+) )?BKM:\s*(\d+) PG:\s*(\d+)/i,
    );
    check(
      stamp &&
        stamp[1] === row.instrument &&
        stamp[4] === book &&
        +stamp[5] === +page + i &&
        (i ? !stamp[2] : +stamp[2] === 1 && +stamp[3] === row.pages),
      'Wrong recording stamp on page ' + (i + 1),
    );
  }
  const stamp = lines[0].match(/\b(\d+\/\d+\/\d{4}) at \d+:\d+/);
  check(stamp && iso(stamp[1]) === row.recorded, 'Mismatched record date');
  let loan, location, borrowers;
  if (/Forgivable Loan Program SUBORDINATE MORTGAGE/i.test(text)) {
    ({ loan, location, borrowers } = assisted($, readings, row));
  } else {
    const amount = principal(
      text,
      readings.slice(1).map((r) => r.join(' ')),
    );
    location = collateral(text);
    for (const extra of readings.slice(1)) {
      const second = extra.join(' ');
      check(
        !/line of credit|credit limit|reverse mortgage/i.test(second),
        'Conflicting instrument type',
      );
      for (const m of second.matchAll(
        /Dollars \(?U\.S\.\s*\$\s*([0-9, ]+\. *\d\d)/gi,
      ))
        check(
          Number(m[1].replace(/[, ]/g, '')) === amount,
          'Conflicting principal OCR',
        );
      if (
        /which (?:currently )?has the address of .{1,130}?296\d\d(?:-\d{4})? \(.?Property Address/i.test(
          second,
        )
      )
        check(
          JSON.stringify(collateral(second).address) ===
            JSON.stringify(location.address),
          'Conflicting collateral OCR',
        );
    }
    const term = (re, label, optional = false) =>
      unique(
        [...text.matchAll(re)].map((m) => clean(m[1])),
        label,
        optional,
      );
    const lender = term(
      /\bLender["']{0,2} *is (.{2,110}?)\.? Lender is *(?:a|an) /gi,
      'lender',
    );
    const trustee = term(
      /\bTrustee["']? is (.{2,110}?)\.? Trustee's address/gi,
      'trustee',
      true,
    );
    const note = date(
      term(
        /promissory no[tl]e (?:[a-z]+ by Borrower and )?dated ([a-z]+ \d{1,2}, \d{4})/gi,
        'note date',
      ),
    );
    const end = date(
      term(/not later than ([a-z]+ \d{1,2}, \d{4})/gi, 'maturity'),
    );
    check(note <= row.recorded && end > note, 'Conflicting term dates');
    const min =
      term(/\bM *I *N:? *((?:\d[ -]*){17}\d)\b/gi, 'MIN', true)?.replace(
        /[ -]/g,
        '',
      ) || null;
    const riders = readings.map(
      (r) =>
        r.join(' ').match(/check box.{1,360}?Security Instrument/i)?.[0] || '',
    );
    const checked = (label) =>
      riders.some((part) =>
        new RegExp('(?:^| )\\[?[x×]\\]? ' + label, 'i').test(part),
      );
    check(
      !trustee ||
        (/^[A-Z][A-Z '.&,\-]{1,80}$/i.test(trustee) &&
          !/\b(?:SUITE|ADDRESS|BLVD|STREET|POST OFFICE)\b/i.test(trustee)),
      'Illegible trustee or conflicting printed edits',
    );
    borrowers = parties($, text);
    for (const m of text.matchAll(
      /Security Instrument["']? means this document, which is dated ([a-z]+ \d{1,2}, \d{4})/gi,
    ))
      check(date(m[1]) <= row.recorded, 'Instrument dated after recording');
    check(!min || /^\d{18}$/.test(min), 'Invalid MIN');
    for (const lines of readings.slice(1)) {
      const raw = lines.join(' ');
      for (const m of raw.matchAll(/\bMIN:? *((?:\d[ -]*){17}\d)\b/gi))
        check(!min || min === m[1].replace(/[ -]/g, ''), 'Conflicting MIN');
    }
    loan = {
      loan_identifier: '45077:' + row.instrument,
      loan_amount: amount,
      note_amount: amount,
      note_date: note,
      end_date: end,
      recording_date: row.recorded,
      lender_name: lender,
      trustee_name: trustee,
      borrower_count: borrowers.length || null,
      property_address_as_written: location.raw,
      mers_mortgage_identification_number: min,
      planned_unit_development_rider_indicator:
        checked('Planned Unit Development Rider') || null,
      condominium_rider_indicator: checked('Condominium Rider') || null,
      prepayment_penalty_indicator: null,
      interest_rate_type: checked('Adjustable Rate Rider')
        ? 'Adjustable'
        : null,
      occupancy: checked('Second Home Rider') ? 'SecondHome' : null,
      mortgage_type:
        /Modified for FHA|FHA Case No|FHA South Carolina Mortgage/i.test(text)
          ? 'Fha'
          : /MODIFIED FOR DEPARTMENT OF VETERANS AFFAIRS/i.test(text) ||
              checked('V\\.A\\. Rider')
            ? 'Va'
            : null,
      loan_term_months: null,
      loan_closing_date: null,
      loan_purpose_type: null,
      note_rate_percent: null,
      lien_priority_type: /SECOND LIEN MORTGAGE/i.test(text)
        ? 'SecondLien'
        : null,
    };
  }
  const ids = $('.detailLabel')
    .filter((_, el) => clean($(el).text()) === 'TMS Number:')
    .next()
    .find('span')
    .map((_, el) => $(el).text().trim())
    .get()
    .filter(Boolean);
  check(
    ids.length <= 1 && ids.every(pin),
    'Multiple or invalid collateral parcels',
  );
  const parcel = ids[0];
  for (const reading of readings) {
    for (const m of reading
      .join(' ')
      .matchAll(
        /(?:A\.?P\.?N\.?|PIN|TMS|Parcel ID|Property ID No\.)[:# ]+([\d.-]+)/gi,
      ))
      check(
        pin(parcel) && m[1].replace(/[.-]/g, '') === parcel.replaceAll('-', ''),
        'Invalid or conflicting printed PIN',
      );
    for (const m of reading
      .join(' ')
      .matchAll(/\b(\d{4})[-.](\d\d)[-.](\d\d)[-.](\d{4})\b/g))
      check(
        parcel && parcel === m.slice(1).join('-'),
        'Conflicting printed PIN',
      );
  }
  const link = (type, from, to) =>
    writeRelationship({
      type,
      from,
      to,
      name: 'rel_' + from + '_to_' + to + '_' + type,
    });
  for (const [key, req] of requests) {
    const name = 'source_http_request_' + key;
    await writeJson(name, req);
    await link(
      'source_http_request_has_source_document',
      name,
      input.capture_documents[key],
    );
  }
  async function emit(name, data, detailSource = false) {
    await writeJson(name, data);
    const type = name.replace(/_\d+$/, '') + '_has_source_http_request';
    await link(type, name, 'source_http_request_instrument');
    if (detailSource) await link(type, name, 'source_http_request_detail');
  }
  await emit('loan', loan, true);
  await emit('normalized_address', location.address);
  await link('loan_has_address', 'loan', 'normalized_address');

  await emit(
    'deed',
    {
      deed_type: 'Mortgage',
      instrument_number: row.instrument,
      book,
      page,
    },
    true,
  );
  await link('loan_has_deed', 'loan', 'deed');
  if (parcel) {
    await writeJson('parcel', { parcel_identifier: parcel });
    await link(
      'parcel_has_source_http_request',
      'parcel',
      'source_http_request_detail',
    );
    await link('parcel_has_loan', 'parcel', 'loan');
  }
  for (const [i, party] of borrowers.entries()) {
    const type = party.name ? 'company' : 'person';
    const name = type + '_' + i;
    await emit(name, party, true);
    await link(type + '_has_loan', name, 'loan');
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
