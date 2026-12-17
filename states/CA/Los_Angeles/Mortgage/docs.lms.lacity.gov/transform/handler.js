export const config = { timeoutMs: 390000 };

function address(street, city, zip) {
  const parts = String(street || '').trim().toUpperCase().replace(/[.,]/g, '').split(/\s+/);
  const abbreviations = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W', STREET: 'ST',
    AVENUE: 'AVE', BOULEVARD: 'BLVD', DRIVE: 'DR', ROAD: 'RD', COURT: 'CT', PLACE: 'PL',
    LANE: 'LN', CIRCLE: 'CIR', TERRACE: 'TER', HIGHWAY: 'HWY', PARKWAY: 'PKWY', TRAIL: 'TRL' };
  const number = /^\d+[A-Z]?(?:-\d+[A-Z]?)?$/.test(parts[0]) ? parts.shift() : null;
  const unitAt = parts.findIndex(s => /^(?:(?:UNIT|APT|STE|SUITE|APARTMENT)$|#)/.test(s));
  const unit = unitAt >= 0 ? parts.splice(unitAt).join(' ').replace(/^(UNIT|APARTMENT|APT|STE|SUITE|#)\s*/, '') : null;
  if (unitAt >= 0 && !unit) throw Error('Incomplete address unit');
  if (parts.length > 1) {
    parts[0] = abbreviations[parts[0]] || parts[0];
    const last = parts.length - 1;
    parts[last] = abbreviations[parts[last]] || parts[last];
  }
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

function assessor(input, parcel) {
  const requests = input.captures.captures.filter(c => c.name === 'detail');
  const request = requests[0]?.request;
  const ain = parcel?.AIN;
  const query = request?.multiValueQueryString?.ain;
  if (requests.length !== 1 || request?.method !== 'GET' ||
      request.url !== 'https://portal.assessor.lacounty.gov/api/parceldetail' ||
      typeof ain !== 'string' || !/^\d{10}$/.test(ain) || !Array.isArray(query) ||
      query.length !== 1 || query[0] !== ain ||
      (input.parcel && input.parcel.parcel_identifier.replace(/-/g, '') !== ain))
    throw Error('Assessor parcel identity mismatch');
  const situs = address(parcel.SitusStreet, parcel.SitusCity, parcel.SitusZipCode);
  if (!situs.street_number || /^0+(?:-|$)/.test(situs.street_number) || !situs.street_name ||
      !/[A-Z]/.test(situs.street_name) || /^(?:UNKNOWN|NONE|NULL|N\/A|UNASSIGNED|VACANT|NO (?:SITUS|ADDRESS))$/.test(situs.street_name) ||
      !situs.city_name || !/\sCA$/i.test(parcel.SitusCity.trim()) ||
      (situs.unit_identifier && /^(?:UNKNOWN|N\/A|NONE)$/.test(situs.unit_identifier)))
    throw Error('Incomplete assessor situs');
  return situs;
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
  const name = /(?:Lender Name|(?:Lender\/)?Beneficiary)\s*[:;]+[ \t]*([^\n]+)/i.exec(original)?.[1]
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
function enrich(loan, original, pages) {
  const id = loan.loan_identifier.split(':')[1];
  const stamp = new RegExp('\\b(?:' + id.slice(0, 4) + '[- ]?0?|' + id.slice(2, 4) + '[- ])' + id.slice(4) + '\\b');
  const deedDate = date(/\bDated\s*[:;]+\s*([\d/]+)/i.exec(original)?.[1]);
  if (deedDate && deedDate > loan.recording_date) throw Error('Execution postdates recording');
  const min = minNumber(original);
  const matches = pages.filter(page => {
    if (/SCHEDULE [AB]\b|MOR[TI1]GAGES\s*\/\s*LIENS|Property Detail/i.test(page)) return false;
    if (/notice of (?:default|trustee.s sale)|substitution of trustee|assignment of deed of trust/i.test(page)) return false;
    const pageMin = minNumber(page);
    if (min && pageMin && min !== pageMin) return false;
    return stamp.test(page) || (min && pageMin === min);
  });
  if (matches.some(page => /line of credit|credit limit|maximum principal amount|reverse mortgage/i.test(page)))
    loan.loan_amount = null;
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
    if (deedDate && /promissory note (?:dated the same date as this|of even date)/i.test(page)) loan.note_date = deedDate;
    // Credit limits and maximum principal clauses are not note amounts.
    const amount = /(?:NOTE AMOUNT\s*:\s*|promissory['’]? note[\s\S]{0,320}?)(?:\$|§)[ _,]*([\d, ]+\.\d{2})/i.exec(page);
    if (amount && !/line of credit|credit limit/i.test(page) &&
        Number(amount[1].replace(/[, ]/g, '')) === loan.loan_amount) loan.note_amount = loan.loan_amount;
  }
}

// The property-detail attachment has last-market and prior-sale columns.
// Tesseract can read these as rows or as separate label/value columns.
// Require the first mortgage's serial AND amount; never join on price alone.
function marketTerms(loans, pages, ain) {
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
    const ids = parcelNumbers(page);
    if (!ids.length || ids.some(id => id !== ain)) continue;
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
    }
  }
}

// Parse only the title report's original debt entries. An assignment, default
// or a notice of sale can reference the same debt with a different instrument.
function debts(text, pages, ain) {
  const loans = [];
  const blocks = text.split(/Type\s+of\s*(?:Instrument|Document)\b\s*[:;]?/i).slice(1);
  for (const block of blocks) {
    if (!/^\s*(?:A deed of trust to secure an indebtedness|(?:SHORT FORM )?DEED OF TRUST(?: AND ASSIGNMENT OF RENTS)?\s*(?:\n|Trustor))/i.test(block)) continue;
    const original = block.split(/(?:The )?Assignment of the above|The assignment|A Substitution|A Notice of|MAILING ADDRESS|SUBORDINATION AGREEMENT/i)[0];
    const amount = /\bAmount\s*[:;]\s*\$\s*((?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?)(?![\d,.])/i.exec(original);
    const when = date(/\b(?:Recorded|Recording Date)\s*[:;]\s*([\d/]+)/i.exec(original)?.[1]);
    // Some title reports put the instrument before the amount and date.
    // Older reports print a two-digit year followed by the seven-digit serial.
    const instrument = /\b(?:Instr\s*No\.?|Instrument|Document\s*#)\s*[:;]\s*(\d{4}|\d{2})[ -]?(\d{7})\b/i.exec(original);
    const principal = amount && Number(amount[1].replace(/,/g, ''));
    if (!when || !instrument || !when.slice(0, 4).endsWith(instrument[1]) || !Number.isFinite(principal) || !(principal > 0))
      throw Error('Cannot verify original deed amount, recording date and instrument');
    const instrumentId = '06037:' + when.slice(0, 4) + instrument[2];
    if (/^0+$/.test(instrument[2]) || loans.some(loan => loan.loan_identifier === instrumentId) ||
        [...original.matchAll(/\b(?:Instr\s*No\.?|Instrument|Document\s*#)\s*[:;]\s*\d/gi)].length !== 1 ||
        [...original.matchAll(/\b(?:Recorded|Recording Date)\s*[:;]\s*\d/gi)].length !== 1 ||
        [...original.matchAll(/\bAmount\s*[:;]\s*\$/gi)].length !== 1)
      throw Error('Ambiguous original deed of trust');
    const trustee = /\bTrustee\s*[:;]+[ \t]*([^\n]+)/i.exec(original)?.[1].trim().replace(/,$/, '');
    loans.push({
      loan_identifier: instrumentId,
      loan_amount: principal, recording_date: when, trustee_name: trustee || null,
      end_date: date(/Maturity Date(?: is)?\s*:\s*([\d/]+)/i.exec(original)?.[1]),
      interest_rate_type: /This Deed of Trust is an ARM/i.test(original) ? 'Adjustable' : null,
      borrower_count: null, lien_priority_type: null, loan_closing_date: null, loan_purpose_type: null,
      lender_name: lender(original), mortgage_type: null, note_amount: null, note_date: null, note_rate_percent: null,
      occupancy: null, prepayment_penalty_indicator: null, mers_mortgage_identification_number: null,
      loan_term_months: null, property_address_as_written: null, condominium_rider_indicator: null,
      planned_unit_development_rider_indicator: null,
    });
    const loan = loans[loans.length - 1];
    if (loan.end_date && loan.end_date < when) throw Error('Maturity before recording');
    enrich(loan, original, pages.filter(page => !parcelNumbers(page).some(id => id !== ain)));
    // Maximum indebtedness on a line of credit is not the borrowed balance.
    if (/line of credit|credit limit|maximum (?:principal|indebtedness)/i.test(original))
      loan.loan_amount = loan.note_amount = null;
  }
  if (!loans.length) throw Error('No supported recorded deeds of trust in this report');
  marketTerms(loans, pages, ain);
  return loans;
}

function parcelNumbers(text) {
  const ids = [];
  for (const label of text.matchAll(/\b(?:A\.?P\.?N\.?s?|Assessor\s*['’]?s Parcel (?:No|Number))\b[^\d\n]*([^\n]*)/gi)) {
    for (const match of label[1].matchAll(/\b(\d{4}[ -]?\d *\d *\d[ -]?\d{3})\b/g))
      ids.push(match[1].replace(/[ -]/g, ''));
  }
  return ids;
}

function checkStreet(raw, situs) {
  const source = address(raw);
  if (!source.street_number?.split('-').includes(situs.street_number) ||
      source.street_name !== situs.street_name || source.street_suffix_type !== situs.street_suffix_type ||
      source.unit_identifier !== situs.unit_identifier ||
      ['street_pre_directional_text', 'street_post_directional_text'].some(
        key => source[key] && situs[key] && source[key] !== situs[key]))
    throw Error('Source street and assessor situs disagree');
  return source;
}

export async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const reports = input.captures.captures.filter(c => /^report(?:-\d{10})?$/.test(c.name));
  const capture = reports[0];
  const file = /^https:\/\/docs\.lms\.lacity\.gov\/OnlineDocs\/(\d{4})\/(\d\d-\d{4}(?:-S\d+)?)_rpt_DBS_(\d\d)-(\d\d)-(\d{4})\.pdf$/i.exec(capture?.request?.url);
  if (reports.length !== 1 || capture.request.method !== 'GET' || !file || file[1] !== file[5] ||
      !date(file[3] + '/' + file[4] + '/' + file[5]) ||
      (input.captures.request_identifier && input.captures.request_identifier !== file[2]))
    throw Error('Missing or conflicting Clerk report');
  const parcel = JSON.parse(await readCapture('detail')).Parcel;
  const normalized = assessor(input, parcel);
  const detail = input.captures.captures.find(c => c.name === 'detail').request;
  const pages = ocr(readCaptureBytes(capture.name), { pages: 60 });
  // Never take identity from a caption, file name, mailing address, or a comparable.
  const text = pages.slice(0, 6).join('\n');
  // OCR can read T as I in the section heading. Never repair APN or instrument digits.
  const schedule = /SCHEDULE\s+A\b([\s\S]+?)MOR[TI1]GAGES\s*\/\s*LIENS\b/i.exec(text);
  if (!schedule) throw Error('Missing title schedule');
  const ids = parcelNumbers(schedule[1]);
  // Scans sometimes lose the label next to the Schedule A APN. Require
  // a complete dashed number immediately before the property line and
  // independent labeled corroboration on the LADBS cover in that case.
  const header = /(\d{4}-\d *\d *\d-\d{3})\s+Property Address\b/i.exec(schedule[1]);
  const printed = header?.[1].replace(/[ -]/g, '');
  const cover = parcelNumbers(text.slice(0, schedule.index));
  const ain = ids[0] || (printed && cover.includes(printed) ? printed : null);
  if (printed && printed !== ain) throw Error('Conflicting Schedule A parcel');
  if (!ain || ain !== parcel.AIN || parcelNumbers(text).some(id => id !== ain) ||
      (capture.name !== 'report' && capture.name !== 'report-' + ain))
    throw Error('Missing or conflicting title report APN');
  const sites = [...schedule[1].matchAll(/Property Address\s*[:.;]?\s*(\d[^\n]+?)(?:\s+[|/])?\s+City\s*:\s*([^\n]+?)(?=\s+County\s*:|\n|$)/gi)];
  if (sites.length !== 1 || !/\bCounty\s*:\s*Los Angeles\b/i.test(schedule[1])) throw Error('Missing or ambiguous Los Angeles County property address');
  const situs = sites[0];
  const title = checkStreet(situs[1], normalized);
  const otherTitles = [...text.matchAll(/Property Address\s*[:.;]?\s*(\d[^\n]+?)(?:\s+[|/])?\s+City\s*:/gi)];
  for (const match of otherTitles) checkStreet(match[1], title);
  for (const match of text.matchAll(/JOB ADDRESS\s*:\s*(\d[^,\n]+)(?:,|\n|$)/gi)) {
    // The cover sometimes renders superscript ordinals as symbols. Compare
    // the exact numeric street only when both other sources independently
    // agree on its full ordinal. Do not change the reported address or unit.
    let street = match[1];
    if (title.street_name === normalized.street_name && /^\d+(?:ST|ND|RD|TH)$/.test(title.street_name)) {
      const digits = title.street_name.slice(0, -2);
      street = street.replace(/(\s)(\d+)[™º°](?=\s)/g, (raw, space, value) =>
        value === digits ? space + title.street_name : raw);
    }
    checkStreet(street, normalized);
    checkStreet(street, title);
  }
  const body = text.slice(schedule.index + schedule[0].length).split(/\bEXHIBIT\s+[B-Z]\b/i)[0];
  // Paired security instruments may secure a single reverse mortgage.
  // Do not report them as distinct advances.
  if (pages.some(page => /secures a reverse mortgage|home equity conversion loan agreement/i.test(page)))
    throw Error('Reverse mortgage instruments do not establish distinct borrowed amounts');
  const loans = debts(body, pages.slice(2), ain);
  if (loans.some(loan => loan.recording_date > date(file[3] + '/' + file[4] + '/' + file[5])))
    throw Error('Recording postdates the Clerk report');
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }
  await writeJson('source_http_request', capture.request);
  if (input.capture_documents?.[capture.name])
    await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents[capture.name]);
  if (!input.parcel) await writeJson('parcel', { parcel_identifier: ain });
  await writeJson('normalized_address', normalized);
  await writeJson('source_http_request_detail', detail);
  if (input.capture_documents?.detail)
    await link('source_http_request_has_source_document', 'source_http_request_detail', input.capture_documents.detail);
  await link('normalized_address_has_source_http_request', 'normalized_address', 'source_http_request_detail');
  for (const [i, loan] of loans.entries()) {
    const name = 'loan_' + loan.loan_identifier.split(':')[1];
    loan.property_address_as_written = situs[1] + ', ' + situs[2].replace(/\s+[-—|]+$/, '');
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
