export const config = { timeoutMs: 300000 };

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

// Parse only the title report's original debt entries. An assignment, default
// or a notice of sale can reference the same debt with a different instrument.
function debts(text) {
  const loans = [];
  for (const block of text.split(/Type of (?:Instrument|Document)\b\s*:?/i).slice(1)) {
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
    const trustee = /Trustee\s*:\s*([^\n]+)/i.exec(original)?.[1].trim().replace(/,$/, '');
    loans.push({
      loan_identifier: '06037:' + when.slice(0, 4) + instrument[2],
      loan_amount: principal, recording_date: when, trustee_name: trustee || null,
      end_date: date(/Maturity Date(?: is)?\s*:\s*([\d/]+)/i.exec(original)?.[1]),
      interest_rate_type: /This Deed of Trust is an ARM/i.test(original) ? 'Adjustable' : null,
      borrower_count: null, lien_priority_type: null, loan_closing_date: null, loan_purpose_type: null,
      lender_name: null, mortgage_type: null, note_amount: null, note_date: null, note_rate_percent: null,
      occupancy: null, prepayment_penalty_indicator: null, mers_mortgage_identification_number: null,
      loan_term_months: null, property_address_as_written: null, condominium_rider_indicator: null,
      planned_unit_development_rider_indicator: null,
    });
  }
  if (!loans.length) throw Error('No supported recorded deeds of trust in this report');
  return loans;
}

export async function handler({ input, readCapture, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const capture = input.captures.captures.find(c => /^report-\d{10}$/.test(c.name));
  if (!capture) throw Error('Missing LADBS title report');
  const ain = capture.name.slice(7);
  const text = ocr(readCaptureBytes(capture.name), { pages: 6 }).join('\n');
  // Check both the schedule header and the legal description. Ignore spaces
  // within a printed number, but never infer digits obscured by a check mark.
  const apns = [...text.matchAll(/\b(?:APN|Assessor['’]s Parcel No)\b[^\d\n]*(\d{4}-\d *\d *\d-\d{3})\b/gi)];
  if (!apns.length || apns.some(m => m[1].replace(/[- ]/g, '') !== ain) ||
      (input.parcel && input.parcel.parcel_identifier.replace(/-/g, '') !== ain))
    throw Error('Missing or conflicting title report APN');
  const situs = /Property Address\s*:?\s*(\d[^\n]+?)(?:\s+\/)?\s+City\s*:\s*([^\n]+?)\s+County\s*:\s*Los Angeles/i.exec(text);
  if (!situs) throw Error('Missing Los Angeles County property address');
  const loans = debts(text);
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
  for (const loan of loans) {
    const name = 'loan_' + loan.loan_identifier.split(':')[1];
    loan.property_address_as_written = situs[1] + ', ' + situs[2];
    await writeJson(name, loan);
    await link('loan_has_address', name, 'normalized_address');
    await link('parcel_has_loan', 'parcel', name);
    await link('loan_has_source_http_request', name, 'source_http_request');
  }
}
