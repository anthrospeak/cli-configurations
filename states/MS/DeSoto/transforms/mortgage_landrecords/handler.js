import { load } from 'cheerio';
const base = 'https://landrecords.desotocountyms.gov/AcclaimWeb/';
function iso(value) {
  const [m, d, y] = value.split('/');
  return [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-');
}
function detail($) {
  $('script,style').remove();
  const t = $('body').text().replace(/\s+/g, ' ');
  const m = t.match(
    /Record Date:\s*(\d+\/\d+\/\d{4}) Book Type:\s*T - TRUST DEED Book \/ Page:\s*(\d+\/\d+) Map #:\s*Number Of Pages:\s*(\d+) Doc Type:\s*T\/D - TRUST DEEDS Grantor\(s\):/i,
  );
  const id = $('#hdnTransactionItemId').val(),
    instrument = $('#hdnInstrumentNumber').val();
  if (
    !m ||
    !/^\d+$/.test(id) ||
    !/^\d+$/.test(instrument) ||
    !(Number(m[3]) > 0)
  )
    throw invalidSourceRecord;
  return {
    id,
    instrument,
    recorded: iso(m[1]),
    book_page: m[2],
    pages: Number(m[3]),
    text: t,
  };
}
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const pin = (value) =>
  typeof value === 'string' && /^[1-9]\d{8}[A-Z0-9 ]{6}\d{7}$/.test(value);
function check(ok, why) {
  if (!ok) throw Error(why);
}
function site(raw, town = '') {
  const line = clean(raw).toUpperCase();
  const city = clean(town).toUpperCase();
  const bad =
    /\b(?:UNASSIGNED|UNNAMED|UNADDRESSED|UNKNOWN|UNAVAILABLE|NONE|NULL|TBD|UNDEFINED|NOT ASSIGNED|NOT AVAILABLE|NO NAME|NO ADDRESS|NO STREET|MULTIPLE|VARIOUS|PENDING|VACANT|TEST|PO BOX|P O BOX|N A|NA|UNK|REDACTED|X+)\b/;
  check(
    !bad.test((line + ' ' + city).replaceAll('.', '')) &&
      (!city || /^[A-Z][A-Z '-]+$/.test(city)),
    'Invalid situs',
  );
  const marker = / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const unit = line.match(marker)?.[1] || null;
  const parts = line.replace(marker, '').split(' ');
  const number = parts.shift();
  const direction = (x) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[x] ||
    (/^(?:N|S|E|W|NE|SE|NW|SW)$/.test(x) ? x : null);
  const post = parts.length > 1 ? direction(parts.at(-1)) : null;
  if (post) parts.pop();
  const types =
    'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Pass Pkwy Pl Pt Rd Rdg Run St Ter Trce Trl Way Xing'.split(
      ' ',
    );
  const last = parts.at(-1);
  const suffix =
    parts.length > 1 &&
    (types.find((t) => t.toUpperCase() === last) ||
      {
        ROAD: 'Rd',
        DRIVE: 'Dr',
        LANE: 'Ln',
        COVE: 'Cv',
        STREET: 'St',
        COURT: 'Ct',
        CIRCLE: 'Cir',
        AVENUE: 'Ave',
      }[last]);
  if (suffix) parts.pop();
  const pre = parts.length > 1 ? direction(parts[0]) : null;
  if (pre) parts.shift();
  const name = parts.join(' ');
  check(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^9{5}/.test(number) &&
      /^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:LOT|UNIT|APT|STE|SUITE|BLDG|TRLR|BOX|PARCEL|N|S|E|W|NW|NE|SW|SE)\b/.test(
        name,
      ) &&
      !/^(?:0+|UNIT|APT|SUITE|STE)$/.test(unit) &&
      (!/ \d+[A-Z]?$/.test(name) ||
        /^(?:US |MS )?(?:HIGHWAY|HWY|ROUTE) \d+[A-Z]?$/.test(name)),
    'Missing or ambiguous property street/unit',
  );
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    city_name: city || null,
    county_name: 'DeSoto',
    state_code: 'MS',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number:
      /^(?:US |MS )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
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
    .filter((_, el) => clean($(el).text()) === 'Grantor(s):')
    .next('.listDocDetails')
    .find('span')
    .map((_, el) => clean($(el).text()).toUpperCase())
    .get();
  const clause = text
    .match(
      /\bBorrower["']? is (.{2,320}?) (?:currently residing|with (?:an )?address of|Borrower is the trustor)/i,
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
    const m = /^([A-Z'-]+), *([A-Z'-]+)(?: ([A-Z'-]+)\.?)?$/.exec(name);
    if (!m || /\b(?:LLC|INC|CORP|TRUST|BANK|TRUSTEE|LP|LLP|LTD)\b/.test(name))
      return [];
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
      /which (?:currently )?has the address of (.{1,170}?)\s*\(["'*# ]*Property Address/gi,
    ),
  ];
  check(
    locations.length === 1,
    'No unique collateral address within pages 1-4',
  );
  const raw = clean(
    locations[0][1]
      .replace(/ › /g, ', ')
      .replace(/\[Street\]\s*\[City\]/gi, '')
      .replace(/ *\[Street\] */gi, ', ')
      .replace(/ +,/g, ','),
  );
  const m = raw.match(
    /^([^,]+), ([A-Z .'-]+),? (?:MISSISSIPPI|MS) (386\d\d)(?:-(\d{4}))?$/i,
  );
  check(m, 'Missing collateral locality');
  const address = site(m[1].replace(/\./g, ''), m[2]);
  address.postal_code = m[3];
  address.plus_four_postal_code = m[4] || null;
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
function principal(text) {
  check(
    !/credit (?:line|limit)|line of credit|open.end mortgage|reverse mortgage|maximum (?:amount of (?:principal|indebtedness)|lien|principal)|future advance mortgage|cross.collateral|modification of mortgage/i.test(
      text,
    ),
    'Unsupported credit instrument',
  );
  const clauses = [
    ...text.matchAll(
      /Note evidences the legal obligation of each Borrower who signed i?the Note to pay Lender (.{1,350}?)Dollars \(U\.S\.\s*\$\s*([0-9, ]+\. *\d\d)\s*\) plus interest/gi,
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
  check(
    amount > 0 &&
      amount < 1e9 &&
      words(Math.floor(amount)) ===
        spelled[1].toUpperCase().replace(/[ -]/g, '') &&
      (spelled[2].toUpperCase() === 'NO' ? '00' : spelled[2]) ===
        digits.slice(-2),
    'Conflicting written principal',
  );
  for (const m of text.matchAll(/\$\s*([\d,]+(?:\s*,\s*\d+)*\s*\.\s*\d\d)/g))
    check(
      Number(m[1].replace(/[, ]/g, '')) === amount,
      'Conflicting dollar amounts',
    );
  return amount;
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
    'Mismatched trust deed requests',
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
    /DEED OF TRUST/i.test(text) &&
      /TRANSFER OF RIGHTS IN THE PROPERTY/i.test(text) &&
      /DeSoto County|County of DeSoto/i.test(text),
    'Missing original deed',
  );
  for (const [i, line] of lines.entries()) {
    const stamps = [
      ...line.matchAll(
        /DK\s*T[_\s]*BK\s*(\d+)\s*PG\s*(\d+)(?:\s*-\s*(\d+))?/gi,
      ),
    ];
    check(
      stamps.length === 1 &&
        stamps[0][1] === book &&
        Number(stamps[0][2]) === Number(page) + i &&
        (!stamps[0][3] ||
          Number(stamps[0][3]) === Number(page) + row.pages - 1),
      'Wrong recording stamp on page ' + (i + 1),
    );
  }
  const stamp = lines[0].match(/\b(\d+\/\d+\/\d{4})\s+\d+:\d+/);
  check(stamp && iso(stamp[1]) === row.recorded, 'Mismatched record date');
  const amount = principal(text);
  const location = collateral(text);
  for (const extra of readings.slice(1)) {
    const second = extra.join(' ');
    check(
      !/line of credit|credit limit|reverse mortgage/i.test(second),
      'Conflicting instrument type',
    );
    for (const m of second.matchAll(
      /Dollars \(U\.S\.\s*\$\s*([0-9, ]+\. *\d\d)/gi,
    ))
      check(
        Number(m[1].replace(/[, ]/g, '')) === amount,
        'Conflicting principal OCR',
      );
    if (
      /which (?:currently )?has the address of .{1,130}?386\d\d(?:-\d{4})? \(.?Property Address/i.test(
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
    term(/promissory note dated ([a-z]+ \d{1,2}, \d{4})/gi, 'note date'),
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
  const borrowers = parties($, text);
  const loan = {
    loan_identifier: '28033:' + row.instrument,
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
    interest_rate_type: checked('Adjustable Rate Rider') ? 'Adjustable' : null,
    occupancy: checked('Second Home Rider') ? 'SecondHome' : null,
    mortgage_type: /Modified for FHA|FHA Case No/i.test(text)
      ? 'Fha'
      : /MODIFIED FOR DEPARTMENT OF VETERANS AFFAIRS/i.test(text) ||
          checked('V\\.A\\. Rider')
        ? 'Va'
        : null,
    loan_term_months: null,
    loan_closing_date: null,
    loan_purpose_type: null,
    note_rate_percent: null,
    lien_priority_type: null,
  };

  const ids = $('.detailLabel')
    .filter((_, el) => clean($(el).text()) === 'Parcel Number:')
    .next()
    .find('span.text')
    .map((_, el) => $(el).text().trim())
    .get()
    .filter(Boolean);
  check(
    ids.length <= 1 && ids.every(pin),
    'Multiple or invalid collateral parcels',
  );
  const parcel = ids[0];
  for (const m of row.text.matchAll(/Parcel # ([0-9A-Z]{9}) (\d{7})/gi))
    check(
      parcel?.replaceAll(' ', '') === m[1] + m[2],
      'Conflicting land index',
    );
  for (const lines of readings)
    for (const m of lines
      .join(' ')
      .matchAll(
        /(?:PARCEL(?: ID| NUMBER)?|TAX ID|A\.?P\.?N\.?)[:# ]+([\d -]{16,26})/gi,
      ))
      check(
        parcel && parcel.replaceAll(' ', '') === m[1].replace(/[ -]/g, ''),
        'Conflicting printed parcel',
      );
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
      deed_type: 'Deed of Trust',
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
