import { load } from 'cheerio';

// A purchase agreement can disclose both existing financing and a new deal.
// Only accept the original principal in the recorded mortgage definition.
export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const capture = input.captures.captures.find((c) => /^exhibit-\d{11}$/.test(c.name));
  if (!capture) throw Error('Missing SEC exhibit');
  const document = input.capture_documents?.[capture.name];
  const source = capture.request;
  if (!document || !source) throw Error('Use --embed-captures with an original prepare response');
  await writeJson('source_http_request', source);
  await writeRelationship({
    type: 'source_http_request_has_source_document',
    name: 'source_http_request_has_source_document',
    from: 'source_http_request',
    to: document,
  });
  const id = capture.name.slice(8);
  const $ = load(await readCapture(capture.name));
  const text = $('body').text().replace(/\s+/g, ' ');
  const debt = text.match(
    /Existing Financing\s*["”] shall mean the loan in the original principal amount of \$([\d,]+(?:\.\d+)?) secured by [^.]{0,120}Mortgage,[^.]{0,300}in favor of the Existing Lender and recorded in the Official Records of Orange County, Florida as Instrument No\. (\d{11})\b/i,
  );
  if (!debt || debt[2] !== id) throw Error('No matching recorded Orange County mortgage');
  const lender = text.match(
    /Existing Lender\s*["”] means, collectively, (.{3,300}?), and their respective successors/i,
  );
  // Restrict addresses to the agreement's definition of the real property.
  const property = text.match(
    /commonly known as (.{10,1500}?)\(collectively, the [“"]\s*Property\s*[”"]\)/i,
  );
  const suffix = {
    PARKWAY: 'Pkwy',
    ROAD: 'Rd',
    BOULEVARD: 'Blvd',
    STREET: 'St',
    DRIVE: 'Dr',
    AVENUE: 'Ave',
  };
  const addresses = [
    ...(property?.[1] || '').matchAll(
      /located at ((\d+) ([A-Z .'-]+?) (Parkway|Road|Boulevard|Street|Drive|Avenue), Orlando, Florida)/gi,
    ),
  ];
  if (!addresses.length) throw Error('No supported collateral address in exhibit');

  await writeJson('loan', {
    loan_identifier: '12095:' + id,
    loan_amount: Number(debt[1].replace(/,/g, '')),
    lender_name: lender?.[1] || null,
    borrower_count: null,
    end_date: null,
    // The purchase agreement lists the addresses but does not reproduce the security instrument.
    property_address_as_written: null,
    // An instrument's "dated as of" date alone does not prove recording or funding.
    recording_date: null,
    loan_closing_date: null,
    note_date: null,
    loan_term_months: null,
    loan_purpose_type: null,
    mortgage_type: null,
    note_amount: null,
    note_rate_percent: null,
    lien_priority_type: null,
    occupancy: null,
    prepayment_penalty_indicator: null,
    mers_mortgage_identification_number: null,
    interest_rate_type: null,
    trustee_name: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  });
  await writeRelationship({
    type: 'loan_has_source_http_request',
    name: 'loan_has_source_http_request',
    from: 'loan',
    to: 'source_http_request',
  });
  for (const [index, match] of addresses.entries()) {
    const name = 'normalized_address_' + index;
    await writeJson(name, {
      street_number: match[2],
      street_name: match[3].toUpperCase(),
      street_suffix_type: suffix[match[4].toUpperCase()],
      city_name: 'ORLANDO',
      state_code: 'FL',
      country_code: 'US',
      county_name: 'Orange',
      postal_code: null,
      street_pre_directional_text: null,
      street_post_directional_text: null,
      plus_four_postal_code: null,
      route_number: null,
      unit_identifier: null,
    });
    await writeRelationship({
      type: 'loan_has_address',
      name: 'loan_has_address_' + index,
      from: 'loan',
      to: name,
    });
  }
}
