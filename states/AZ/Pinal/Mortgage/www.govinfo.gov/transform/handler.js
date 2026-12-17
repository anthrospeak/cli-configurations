export const config = { timeoutMs: 240000 };

function isoDate(text) {
  const months = 'January February March April May June July August September October November December'.split(' ');
  const [name, day, year] = text.replace(',', '').split(' ');
  const month = months.findIndex(v => v.toLowerCase() === name.toLowerCase()) + 1;
  const date = year + '-' + String(month).padStart(2, '0') + '-' + day.padStart(2, '0');
  if (!month || new Date(date).toISOString().slice(0, 10) !== date) throw Error('Invalid court date');
  return date;
}

export async function handler({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const orders = input.captures.captures.filter(c => /^order-\d{4}-\d{6}$/.test(c.name));
  if (orders.length !== 1) throw Error('Expected one order with a Pinal instrument number');
  const { name, request } = orders[0];
  const expected = name.slice('order-'.length);
  if (!/^https:\/\/www\.govinfo\.gov\/content\/pkg\/USCOURTS-azd-/.test(request.url)) {
    throw Error('Expected a District of Arizona order from GovInfo');
  }

  // Recognize the security instrument in the background section only. The
  // order can also mention later assignments, substitutions and trustee sales.
  const text = ocr(readCaptureBytes(name), { pages: 2 }).join(' ').replace(/\s+/g, ' ');
  const recording = /On ([A-Za-z]+ \d{1,2}, \d{4}), the Deed(?: of Trust)? was recorded in the Pinal County Recorder['’]s Office as (?:\d{1,2} )?Instrument No\. (\d{4}-\d{6})\b/i.exec(text);
  if (!recording || recording[2] !== expected) throw Error('Missing or mismatched Pinal recording');
  const context = text.slice(Math.max(0, recording.index - 1000), recording.index);
  if (!/Promissory Note was secured by a Deed of Trust\b/i.test(context)) {
    throw Error('Recording is not identified as security for a promissory note');
  }
  const note = /On ([A-Za-z]+ \d{1,2}, \d{4}), Plaintiff and ([A-Z][A-Za-z ., &'-]{2,90}?) (?:\([^)]{1,50}\) )?executed a (?:\d{1,2} )?Promissory Note/i.exec(context);
  const loan = {
    loan_identifier: '04021:' + recording[2],
    recording_date: isoDate(recording[1]),
    lender_name: note?.[2] ?? null,
    note_date: note ? isoDate(note[1]) : null,
    loan_purpose_type: /credit line to (?:\d{1,2} )?purchase the property/i.test(context) ? 'Purchase' : null,
    // A revolving credit limit does not establish how much was borrowed.
    loan_amount: null,
    note_amount: null,
    borrower_count: null,
    end_date: null,
    lien_priority_type: null,
    loan_closing_date: null,
    mortgage_type: null,
    note_rate_percent: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    mers_mortgage_identification_number: null,
    loan_term_months: null,
    interest_rate_type: null,
    trustee_name: null,
    property_address_as_written: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  };

  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to });
  await writeJson('source_http_request', request);
  const document = input.capture_documents?.[name];
  if (document) await link('source_http_request_has_source_document', 'source_http_request', document);

  await writeJson('loan', loan);
  await writeJson('deed', { deed_type: 'Deed of Trust', instrument_number: recording[2] });
  // Only the recording jurisdiction is supported. Do not attach an unrelated
  // assessor parcel or infer the property street from a party's address.
  await writeJson('normalized_address', {
    county_name: 'Pinal',
    state_code: 'AZ',
    country_code: 'US',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
    street_name: null,
    street_number: null,
    street_pre_directional_text: null,
    street_post_directional_text: null,
    street_suffix_type: null,
    unit_identifier: null,
  });
  await link('loan_has_deed', 'loan', 'deed');
  await link('loan_has_address', 'loan', 'normalized_address');
  for (const entity of ['loan', 'deed', 'normalized_address']) {
    await link(entity + '_has_source_http_request', entity, 'source_http_request');
  }
}
