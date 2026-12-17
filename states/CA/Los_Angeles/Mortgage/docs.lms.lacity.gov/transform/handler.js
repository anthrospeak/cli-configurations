export const config = { timeoutMs: 390000 };

function address(street, city, zip) {
  const parts = String(street || '').trim().toUpperCase().replace(/\./g, '').split(/\s+/);
  const number = /^\d+[A-Z]?(?:-\d+[A-Z]?)?$/.test(parts[0]) ? parts.shift() : null;
  const unitAt = parts.findIndex(s => /^(?:(?:UNIT|APT|STE)$|#)/.test(s));
  const unit = unitAt >= 0 ? parts.splice(unitAt).join(' ').replace(/^(UNIT|APT|STE|#)\s*/, '') : null;
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const pre = direction.test(parts[0]) ? parts.shift() : null;
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null;
  const suffix = ['Ave', 'St', 'Blvd', 'Dr', 'Rd', 'Ct', 'Way', 'Pl', 'Ln', 'Cir', 'Ter', 'Hwy', 'Pkwy', 'Trl']
    .find(s => s.toUpperCase() === parts[parts.length - 1]);
  if (suffix) parts.pop();
  const postal = /^(\d{5})(?:-(\d{4}))?$/.exec(zip);
  return {
    street_number: number, street_pre_directional_text: pre, street_name: parts.join(' ') || null,
    street_suffix_type: suffix || null, street_post_directional_text: post,
    unit_identifier: unit || null, route_number: null,
    city_name: city?.toUpperCase().replace(/\s+CA$/, '').trim() || null,
    county_name: 'Los Angeles', state_code: 'CA', country_code: 'US',
    postal_code: postal?.[1] || null, plus_four_postal_code: postal?.[2] || null,
  };
}

function date(raw) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  if (!m) return null;
  const iso = m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0');
  const parsed = new Date(iso);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(iso) ? iso : null;
}

// Require a complete MIN and a valid check digit, including when OCR
// separates a printed number with spaces or hyphens.
function minNumber(text) {
  const digits = /\bMIN\s*[:;#]?\s*(\d(?:[ -]*\d){17})\b/i.exec(text)?.[1].replace(/[ -]/g, '');
  if (!digits) return null;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const value = Number(digits[i]) * (i % 2 ? 1 : 2);
    sum += value > 9 ? value - 9 : value;
  }
  return sum % 10 === 0 ? digits : null;
}

function lender(original) {
  // MERS is a nominee. Use the named principal, never a later assignee.
  const name = /(?:Lender\/)?Beneficiary\s*[:;]+[ \t]*([^\n]+)/i.exec(original)?.[1]
    .split(/as nominee for\s+/i).pop().split(/,\s+a[n]?\s+.*Corporation\b|\s+D\.B\.A\b/i)[0]
    .trim().replace(/,$/, '');
  if (!name || /^(MERS\b|Mortgage Electronic Registration Systems)/i.test(name)) return null;
  return /\b(?:bank|mortgage|inc|corp|corporation|company|LLC|association|credit union)\b/i.test(name) ? name : null;
}

function writtenDate(value) {
  const m = /\b([a-z]+)\s+(\d{1,2})[,.]?\s+(\d{4})\b/i.exec(value);
  if (!m) return null;
  const month = 'january february march april may june july august september october november december'
    .split(' ').indexOf(m[1].toLowerCase()) + 1;
  return month ? date(month + '/' + m[2] + '/' + m[3]) : null;
}

// Match recorded attachments by the instrument stamp, including image
// footers with a zero-padded serial. Keep notices and assignments out.
function enrich(loan, original, pages, uniqueDate) {
  const id = loan.loan_identifier.split(':')[1];
  const stamp = new RegExp('\\b(?:' + id.slice(0, 4) + '[- ]?0?|' + id.slice(2, 4) + '[- ])' + id.slice(4) + '\\b');
  const deedDate = date(/\bDated\s*[:;]+\s*([\d/]+)/i.exec(original)?.[1]);
  const min = minNumber(original);
  const matches = pages.filter(page => {
    // A short-form deed can lack a readable stamp. Only use its
    // same-date note when the execution date is unique in Schedule B.
    if (uniqueDate && /deed of trust and assignment of rents/i.test(page) && /promissory note of even date/i.test(page) &&
        writtenDate(/this deed of trust,\s*made([\s\S]{1,40})/i.exec(page)?.[1]) === deedDate)
      return true;
    if (/notice of (?:default|trustee.s sale)|substitution of trustee|assignment of deed of trust/i.test(page)) return false;
    return stamp.test(page) || (min && minNumber(page) === min);
  });
  const text = matches.join('\n');
  loan.mers_mortgage_identification_number = min || minNumber(text);
  if (/this is a first deed of trust/i.test(text)) loan.lien_priority_type = 'FirstLien';
  if (/this deed of trust is a second\b/i.test(text)) loan.lien_priority_type = 'SecondLien';
  if (/payment of interest at a variable interest rate/i.test(text)) loan.interest_rate_type = 'Adjustable';
  if (/occupancy rider[\s\S]{1,1600}by the borrower as (?:their |his |her |a |its )?principal residence/i.test(text))
    loan.occupancy = 'PrimaryResidence';

  // Use only explicit borrower definitions, not the grantor or trustor list.
  const borrowers = /\bBorrower[”"'.]*\s+(?:(?:is|1s)\s+)?([\s\S]{1,240}?)(?=\s+(?:Borrower[’']s address|Borrower (?:is|1s) the trustor|will be called))/i.exec(text)?.[1];
  if (borrowers) {
    const people = borrowers.match(/\b(?:man|woman)\b/gi);
    if (/husband and wife/i.test(borrowers)) loan.borrower_count = 2;
    else if (people?.length) loan.borrower_count = people.length;
    else if (/as (?:his|her) sole and separate property/i.test(borrowers)) loan.borrower_count = 1;
  }

  for (const page of matches) {
    const note = /promissory['’]? note[\s\S]{0,65}?dated\s+([\s\S]{1,35})/i.exec(page);
    if (note && deedDate && writtenDate(note[1]) === deedDate) loan.note_date = deedDate;
    if (/promissory note (?:dated the same date as this|of even date)/i.test(page)) loan.note_date = deedDate;
    // Credit limits and maximum principal clauses are not note amounts.
    const amount = /(?:NOTE AMOUNT\s*:\s*|promissory['’]? note[\s\S]{0,320}?)(?:\$|§)[ _,]*([\d, ]+\.\d{2})/i.exec(page);
    if (amount && !/line of credit|credit limit/i.test(page) &&
        Number(amount[1].replace(/[, ]/g, '')) === loan.loan_amount) loan.note_amount = loan.loan_amount;
  }
}

// The property-detail attachment has last-market and prior-sale columns.
// Tesseract can read these as rows or as separate label/value columns.
// Require the first mortgage's serial AND amount; never join on price alone.
function marketTerms(loans, pages) {
  const types = { CONV: 'Conventional', FHA: 'Fha', VA: 'Va' };
  const amount = /\$([\d,]+)\s*\/\s*(CONV|FHA|VA)\b/i;
  function apply(loan, match, rateLine, priority) {
    loan.mortgage_type = types[match[2].toUpperCase()];
    loan.lien_priority_type ??= priority;
    const rate = /(?:(\d{1,2}\.\d{1,3})\s*)?\/\s*(ADJ|FIXED)\b/i.exec(rateLine);
    if (rate) {
      loan.interest_rate_type ??= rate[2].toUpperCase() === 'ADJ' ? 'Adjustable' : 'Fixed';
      if (Number(rate[1]) > 0) loan.note_rate_percent = Number(rate[1]);
    }
  }
  for (const page of pages) {
    if (!/Property Detail/i.test(page) || !/Last Market/i.test(page) || !/1st Mtg Amount\/Type/i.test(page)) continue;
    const lines = page.split(/\n+/).map(line => line.trim()).filter(Boolean);
    for (let i = 0; i + 2 < lines.length; i++) {
      const first = amount.exec(lines[i]);
      const serial = /(?:^|#:\s*)(\d{5,7})$/.exec(lines[i + 2])?.[1];
      if (!first || !serial) continue;
      const candidates = loans.filter(l => l.loan_identifier.endsWith(serial.padStart(7, '0')) &&
        l.loan_amount === Number(first[1].replace(/,/g, '')));
      if (candidates.length !== 1) continue;
      const loan = candidates[0];
      apply(loan, first, lines[i + 1], 'FirstLien');
      const second = amount.exec(lines[i + 3] || '');
      if (!second || !/2nd Mtg Amount\/Type/i.test(page)) continue;
      const paired = loans.filter(l => l !== loan && l.recording_date === loan.recording_date &&
        l.loan_amount === Number(second[1].replace(/,/g, '')));
      if (paired.length === 1) apply(paired[0], second, lines[i + 4] || '', 'SecondLien');
    }
  }
}

// Parse only the title report's original debt entries. An assignment, default
// or a notice of sale can reference the same debt with a different instrument.
function debts(text, pages) {
  const loans = [];
  const blocks = text.split(/Type of (?:Instrument|Document)\b\s*:?/i).slice(1);
  const dates = blocks.map(block => date(/\bDated\s*[:;]+\s*([\d/]+)/i.exec(block)?.[1]));
  for (const [i, block] of blocks.entries()) {
    if (!/^\s*(?:A deed of trust to secure an indebtedness|DEED OF TRUST(?: AND ASSIGNMENT OF RENTS)?\s*(?:\n|Trustor))/i.test(block)) continue;
    const original = block.split(/(?:The )?Assignment of the above|The assignment|A Substitution|A Notice of|MAILING ADDRESS|SUBORDINATION AGREEMENT/i)[0];
    const amount = /Amount\s*:\s*\$\s*((?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2})\b/i.exec(original);
    const when = date(/Recorded\s*[:;]\s*([\d/]+)/i.exec(original)?.[1]);
    // Some title reports put the instrument before the amount and date.
    // Older reports print a two-digit year followed by the seven-digit serial.
    const instrument = /\b(?:Instr\s*No\.?|Instrument)\s*[:;]\s*(\d{4}|\d{2})[ -]?(\d{7})\b/i.exec(original);
    const principal = amount && Number(amount[1].replace(/,/g, ''));
    if (!when || !instrument || !when.slice(0, 4).endsWith(instrument[1]) || !(principal > 0))
      throw Error('Cannot verify original deed amount, recording date and instrument');
    const trustee = /Trustee\s*[:;]+\s*([^\n]+)/i.exec(original)?.[1].trim().replace(/,$/, '');
    loans.push({
      loan_identifier: '06037:' + when.slice(0, 4) + instrument[2],
      loan_amount: principal, recording_date: when, trustee_name: trustee || null,
      end_date: date(/Maturity Date(?: is)?\s*:\s*([\d/]+)/i.exec(original)?.[1]),
      interest_rate_type: /This Deed of Trust is an ARM/i.test(original) ? 'Adjustable' : null,
      borrower_count: null, lien_priority_type: null, loan_closing_date: null, loan_purpose_type: null,
      lender_name: lender(original), mortgage_type: null, note_amount: null, note_date: null, note_rate_percent: null,
      occupancy: null, prepayment_penalty_indicator: null, mers_mortgage_identification_number: null,
      loan_term_months: null, property_address_as_written: null, condominium_rider_indicator: null,
      planned_unit_development_rider_indicator: null,
    });
    enrich(loans[loans.length - 1], original, pages, dates[i] && dates.indexOf(dates[i]) === dates.lastIndexOf(dates[i]));
  }
  if (!loans.length) throw Error('No supported recorded deeds of trust in this report');
  marketTerms(loans, pages);
  return loans;
}

export async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const capture = input.captures.captures.find(c => /^report-\d{10}$/.test(c.name));
  if (!capture) throw Error('Missing LADBS title report');
  const ain = capture.name.slice(7);
  const pages = ocr(readCaptureBytes(capture.name), { pages: 60 });
  // Only Schedule A/B defines the parcel and original loan identities.
  const text = pages.slice(0, 6).join('\n');
  // Check both the schedule header and the legal description. Ignore spaces
  // within a printed number, but never infer digits obscured by a check mark.
  const apns = [...text.matchAll(/\b(?:APN|Assessor['’]s Parcel No)\b[^\d\n]*(\d{4}-\d *\d *\d-\d{3})\b/gi)];
  if (!apns.length || apns.some(m => m[1].replace(/[- ]/g, '') !== ain) ||
      (input.parcel && input.parcel.parcel_identifier.replace(/-/g, '') !== ain))
    throw Error('Missing or conflicting title report APN');
  const situs = /Property Address\s*:?\s*(\d[^\n]+?)(?:\s+\/)?\s+City\s*:\s*([^\n]+?)\s+County\s*:\s*Los Angeles/i.exec(text);
  if (!situs) throw Error('Missing Los Angeles County property address');
  const loans = debts(text, pages.slice(5));
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }
  await writeJson('source_http_request', capture.request);
  if (input.capture_documents?.[capture.name])
    await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents[capture.name]);
  if (!input.parcel) await writeJson('parcel', { parcel_identifier: ain });
  // The source may have a historical ZIP, a street range or a missing directional.
  // Use the assessor situs only after verifying both records identify this AIN.
  const detail = input.captures.captures.find(c => c.name === 'detail')?.request;
  const parcel = JSON.parse(await readCapture('detail')).Parcel;
  if (detail?.multiValueQueryString?.ain?.[0] !== ain || parcel?.AIN !== ain)
    throw Error('Assessor address does not match the source APN');
  const normalized = address(parcel.SitusStreet, parcel.SitusCity, parcel.SitusZipCode);
  if (!normalized.street_number || !normalized.street_name) throw Error('Incomplete assessor situs');
  // LADBS can give a range such as "520-520 1/2". Only accept a
  // range when the assessor number is an endpoint on the same street.
  const source = address(situs[1].replace(/^(\d+-\d+) 1\/2\s+/, '$1 '));
  if (!source.street_number?.split('-').includes(normalized.street_number) ||
      source.street_name !== normalized.street_name ||
      source.street_suffix_type !== normalized.street_suffix_type ||
      source.unit_identifier !== normalized.unit_identifier ||
      ['street_pre_directional_text', 'street_post_directional_text'].some(
        key => source[key] && normalized[key] && source[key] !== normalized[key]))
    throw Error('Source street and assessor situs disagree');
  await writeJson('normalized_address', normalized);
  await writeJson('source_http_request_detail', detail);
  if (input.capture_documents?.detail)
    await link('source_http_request_has_source_document', 'source_http_request_detail', input.capture_documents.detail);
  await link('normalized_address_has_source_http_request', 'normalized_address', 'source_http_request_detail');
  for (const [i, loan] of loans.entries()) {
    const name = 'loan_' + loan.loan_identifier.split(':')[1];
    loan.property_address_as_written = situs[1] + ', ' + situs[2];
    await writeJson(name, loan);
    await link('loan_has_address', name, 'normalized_address');
    await link('parcel_has_loan', 'parcel', name);
    await link('loan_has_source_http_request', name, 'source_http_request');
    // The group has one loan_has_deed slot. Preserve each instrument
    // with its own source link and the same identifier used for the loan.
    const instrument = loan.loan_identifier.split(':')[1];
    const deed = 'deed_' + instrument;
    await writeJson(deed, { deed_type: 'Deed of Trust', instrument_number: instrument });
    await link('deed_has_source_http_request', deed, 'source_http_request');
    if (!i) await link('loan_has_deed', name, deed);
  }
}
