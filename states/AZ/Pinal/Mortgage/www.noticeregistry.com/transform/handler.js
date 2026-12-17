import * as cheerio from 'cheerio';

function isoDate(value) {
  const [month, day, year] = value.split('/');
  const iso = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0');
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid deed date');
  return iso;
}

function collateral(text) {
  // Only the designated collateral address, never the sale venue or the
  // mailing address of a trustor, trustee or beneficiary.
  const locations = [...text.matchAll(/\bStreet Address(?: or Identifiable Location)?:\s*([\w .'#,-]+?,? AZ \d{5}(?:-\d{4})?)\b/gi)];
  if (locations.length !== 1) throw Error('Expected one collateral address');
  const suffix = {
    RD: 'Rd', ROAD: 'Rd', DR: 'Dr', DRIVE: 'Dr', LN: 'Ln', LANE: 'Ln',
    ST: 'St', STREET: 'St', AVE: 'Ave', AVENUE: 'Ave', CT: 'Ct', COURT: 'Ct',
    PL: 'Pl', PLACE: 'Pl', CIR: 'Cir', CIRCLE: 'Cir', WAY: 'Way',
  };
  const street = /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9 .'-]+?) (RD|ROAD|DR|DRIVE|LN|LANE|ST|STREET|AVE|AVENUE|CT|COURT|PL|PLACE|CIR|CIRCLE|WAY),? ([A-Z '-]+),? AZ (\d{5})(?:-(\d{4}))?$/.exec(locations[0][1].toUpperCase());
  if (!street) throw Error('Unsupported Pinal collateral address');
  return {
    county_name: 'Pinal',
    country_code: 'US',
    state_code: 'AZ',
    street_number: street[1],
    street_pre_directional_text: street[2] || null,
    street_name: street[3],
    street_suffix_type: suffix[street[4]],
    city_name: street[5],
    postal_code: street[6],
    plus_four_postal_code: street[7] || null,
    route_number: null,
    street_post_directional_text: null,
    unit_identifier: null,
  };
}

// The loan schema allows the acting trustee. Require a designation in the
// notice and corroboration in its dated signature, not just a contact name.
function signedTrustee(text) {
  const names = [...text.matchAll(/\b(Current Trustee|Name and Address of Trustee\/Agent): ([A-Z][A-Z .,'&-]{1,100}?) (?=\d+ )/gi)];
  if (names.length !== 1 || !/\bthe successor trustee\b/i.test(text)) return null;
  const [, role, name] = names[0];
  const signed = /\bDated: \d{1,2}\/\d{1,2}\/\d{4} (.+)$/i.exec(text)?.[1];
  if (!signed?.toUpperCase().startsWith(name.toUpperCase() + ' ')) return null;
  if (/Agent/i.test(role) && !/^ By:/i.test(signed.slice(name.length))) return null;
  return name;
}

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const { name, request } = captures[0];
  const expected = /^notice-(\d{4}-\d{6})-(\d{8}[a-z0-9])$/.exec(name);
  if (captures.length !== 1 || !expected || !/^https:\/\/www\.noticeregistry\.com\/arizona\/notice\/foreclosure-[a-z0-9-]+$/.test(request.url)) {
    throw Error('Expected one Arizona notice capture');
  }

  // Parse the reproduced notice itself. Exclude summaries and nearby listings.
  const $ = cheerio.load(await readCapture(name));
  const body = $('blockquote pre');
  const text = body.text().replace(/\s+/g, ' ').trim();
  if (body.length !== 1 || !/\bNotice of Trustee['’]s Sale\b/i.test(text)) throw Error('Expected a trustee sale notice');
  const deeds = [...text.matchAll(/\bDeed of Trust dated (\d{1,2}\/\d{1,2}\/\d{4}) and recorded (?:on )?(\d{1,2}\/\d{1,2}\/\d{4}),? as Instrument No\. (\d{4}-\d{6}),? in the office of the County Recorder of Pinal County, Arizona\b/gi)];
  if (deeds.length !== 1 || deeds[0][3] !== expected[1]) throw Error('Missing or mismatched Pinal recording');
  const [, dated, recorded, instrument] = deeds[0];
  const recordingDate = isoDate(recorded);
  if (isoDate(dated) > recordingDate || recordingDate.slice(0, 4) !== instrument.slice(0, 4)) {
    throw Error('Inconsistent Pinal recording date');
  }
  const parcels = [...text.matchAll(/\bTax Parcel Number: (\d{3}-\d{2}-\d{3}[0-9A-Z])(?= (?:Street Address|Original Principal Balance)\b)/gi)];
  const apn = parcels[0]?.[1].replace(/-/g, '').toUpperCase();
  if (parcels.length !== 1 || apn !== expected[2].toUpperCase()) throw Error('Missing or mismatched collateral APN');
  const address = collateral(text);

  // A beneficiary label alone does not establish note ownership. Neither
  // the deed date nor the auction date is a note date. Redacted balances
  // leave only a dollar sign, so require a full amount before the next label.
  const balanceText = body.clone();
  balanceText.find('.nr-redaction').replaceWith(' [redacted] ');
  const principal = /\bOriginal Principal Balance(?: as shown on Deed of Trust)?: \$\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?) (?=(?:Name and Address of )?Current Beneficiary:)/i.exec(balanceText.text().replace(/\s+/g, ' '));
  const amount = principal && Number(principal[1].replace(/,/g, ''));
  const trustor = /\bOriginal Trustor: ([A-Z0-9 .,&'-]+? LLC), an Arizona limited liability company\b/i.exec(text);
  const loan = {
    loan_identifier: '04021:' + instrument,
    recording_date: recordingDate,
    lender_name: null,
    note_date: null,
    loan_purpose_type: null,
    loan_amount: amount > 0 ? amount : null,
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
    trustee_name: signedTrustee(text),
    property_address_as_written: null,
    condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  };

  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'relationship_' + from + '_' + to });
  await writeJson('source_http_request', request);
  const document = input.capture_documents?.[name];
  if (document) await link('source_http_request_has_source_document', 'source_http_request', document);

  await writeJson('loan', loan);
  if (trustor) {
    await writeJson('company', { name: trustor[1], sunbiz_document_number: null });
    await link('company_has_loan', 'company', 'loan');
    await link('company_has_source_http_request', 'company', 'source_http_request');
  }
  await writeJson('deed', { deed_type: 'Deed of Trust', instrument_number: instrument });
  await writeJson('parcel', { parcel_identifier: apn });
  await writeJson('normalized_address', address);
  await link('parcel_has_loan', 'parcel', 'loan');
  await link('loan_has_deed', 'loan', 'deed');
  await link('loan_has_address', 'loan', 'normalized_address');
  for (const entity of ['loan', 'deed', 'parcel', 'normalized_address']) {
    await link(entity + '_has_source_http_request', entity, 'source_http_request');
  }
}
