import * as cheerio from 'cheerio';

function isoDate(value) {
  const named = /^([A-Za-z]+) (\d{1,2}), (\d{4})$/.exec(value);
  const months = 'january february march april may june july august september october november december'.split(' ');
  const [month, day, year] = named
    ? [String(months.indexOf(named[1].toLowerCase()) + 1), named[2], named[3]]
    : value.split('/');
  const iso = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0');
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid deed date');
  return iso;
}

// Parse the complete situs. Never publish a ZIP-only address or fold an
// unrecognized secondary identifier into the street or city.
function parseSitus(raw) {
  const directions = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' };
  const value = raw.trim().toUpperCase().replace(/\s+/g, ' ').replace(/\.(?=[ ,])/g, '')
    .replace(/^(\d+[A-Z]?) (NORTH|SOUTH|EAST|WEST) /, (_, n, d) => n + ' ' + directions[d] + ' ');
  const suffixes = {
    RD: 'Rd', ROAD: 'Rd', DR: 'Dr', DRIVE: 'Dr', LN: 'Ln', LANE: 'Ln',
    ST: 'St', STREET: 'St', AVE: 'Ave', AVENUE: 'Ave', CT: 'Ct', COURT: 'Ct',
    PL: 'Pl', PLACE: 'Pl', CIR: 'Cir', CIRCLE: 'Cir', WAY: 'Way',
    TRL: 'Trl', TRAIL: 'Trl', HWY: 'Hwy', HIGHWAY: 'Hwy', BLVD: 'Blvd',
    BOULEVARD: 'Blvd', PKWY: 'Pkwy', PARKWAY: 'Pkwy', TER: 'Ter',
    TERRACE: 'Ter', LOOP: 'Loop', PATH: 'Path', RUN: 'Run', SQ: 'Sq', PASS: 'Pass',
  };
  const street = /^(\d+[A-Z]?) (?:([NS][EW]?|[EW]) )?([A-Z0-9.'-]+(?: [A-Z0-9.'-]+)*?) (RD|ROAD|DR|DRIVE|LN|LANE|ST|STREET|AVE|AVENUE|CT|COURT|PL|PLACE|CIR|CIRCLE|WAY|TRL|TRAIL|HWY|HIGHWAY|BLVD|BOULEVARD|PKWY|PARKWAY|TER|TERRACE|LOOP|PATH|RUN|SQ|PASS)\b(?: ([NS][EW]?|[EW]))?(?:,? (?:# ?|(?:UNIT|APT|STE|SUITE|SPACE|LOT) #?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?,? ([A-Z][A-Z '-]*),? AZ (8[56]\d{3})(?:-(\d{4}))?$/.exec(value);
  if (!street || /^0+[A-Z]?$/.test(street[1]) || !suffixes[street[4]] ||
      !/[A-Z0-9]/.test(street[3]) ||
      /\b(?:UNKNOWN|UNASSIGNED|NONE|TBD|UNIT|APT|STE|SUITE|SPACE|LOT|BLDG|BUILDING|APARTMENT|TRLR|[NS][EW]?|[EW])\b/.test(street[3] + ' ' + street[7]) ||
      street[7].split(' ').some(word => suffixes[word])) {
    throw Error('Missing or ambiguous Pinal situs street, unit or city');
  }
  return {
    county_name: 'Pinal',
    country_code: 'US',
    state_code: 'AZ',
    street_number: street[1],
    street_pre_directional_text: street[2] || null,
    street_name: street[3],
    street_suffix_type: suffixes[street[4]],
    street_post_directional_text: street[5] || null,
    unit_identifier: street[6] || null,
    city_name: street[7],
    postal_code: street[8],
    plus_four_postal_code: street[9] || null,
    route_number: null,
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
  const { name, request } = captures.find(c => c.name !== 'collateral-detail') || {};
  if (captures.length !== (captures.some(c => c.name === 'collateral-detail') ? 2 : 1) || request?.method !== 'GET' ||
      !/^https:\/\/www\.noticeregistry\.com\/arizona\/notice\/foreclosure-(?:[a-z0-9]+-)*\d+$/.test(request.url)) {
    throw Error('Expected one Arizona notice capture');
  }
  const $ = cheerio.load(await readCapture(name));
  const canonical = $('link[rel="canonical"]');
  const body = $('blockquote pre');
  if (canonical.length !== 1 || canonical.attr('href') !== request.url || body.length !== 1) {
    throw Error('Missing or misdirected public notice');
  }
  // Preserve gaps. Redacted fragments must never join into apparent facts.
  body.find('.nr-redaction, .nr-redaction-run').replaceWith(' [redacted] ');
  const text = body.text().replace(/\s+/g, ' ').trim();
  if (text.match(/\bNotice of Trustee(?:['’]s)? Sale\b/gi)?.length !== 1 ||
      text.match(/\b(?:Deed of Trust|trust deed) (?:dated|recorded)\b/gi)?.length !== 1) {
    throw Error('Missing or ambiguous trustee sale collateral');
  }
  // Keep the instrument and both dates inside the same Pinal recording
  // clause. A notice may separately cite plats, assignments and sale dates.
  const deed = /\b(?:Deed of Trust|trust deed) (?:dated (\d{1,2}\/\d{1,2}\/\d{4}|[A-Za-z]+ \d{1,2}, \d{4})(?: and|,) )?recorded (?:on )?(\d{1,2}\/\d{1,2}\/\d{4}|[A-Za-z]+ \d{1,2}, \d{4}),? (?:as|in) (?:Instrument|Document) (?:No\.|Number) (\d{4}-\d{6})(?: at Docket -- Page --)?(?:,? in the office of the County Recorder of | of official records in the Office of the Recorder of |, (?:Book XX,? Page XX|book number , at page ), records of | ?, )Pinal County, (?:Arizona|AZ)\b/i.exec(text);
  if (!deed) throw Error('Missing or ambiguous Pinal recording');
  const [, dated, recorded, instrument] = deed;
  const recordingDate = isoDate(recorded);
  if ((dated && isoDate(dated) > recordingDate) || recordingDate.slice(0, 4) !== instrument.slice(0, 4)) {
    throw Error('Inconsistent Pinal recording date');
  }

  const locations = [...text.matchAll(/\b(?:Property Address|Street Address(?: or Identifiable Location|(?:\/location of the real property described above| and other common designation, if any, of the real property described above)? is purported to be)?): ([\w .'#,-]{1,150}? AZ \d{5}(?:-\d{4})?)\.? (?=Tax Parcel|A\.?P\.?N\.?:|In accordance with\b|Lot \d)/gi)];
  const parcels = [...text.matchAll(/\b(?:Tax Parcel (?:Number(?:\(s\))?|No\.)|A\.?P\.?N\.?): (\d{3}-\d{2}-\d{3}[0-9A-Z])(?: ?(\d)| \|\| (\d{3}-\d{2}-\d{3}[0-9A-Z]\d))?\.? (?=Street Address|Original Principal Balance|The undersigned Trustee)/gi)];
  if (locations.length !== 1 || parcels.length !== 1) throw Error('Missing or ambiguous collateral street or APN');
  const location = locations[0];
  const parcel = parcels[0];
  const apn = parcel[1].replace(/-/g, '').toUpperCase();
  const gap = text.slice(location.index + location[0].length, parcel.index);
  if (Math.min(location.index, parcel.index) < deed.index + deed[0].length ||
      (parcel.index < location.index && parcel.index + parcel[0].length !== location.index) ||
      (gap && !/^LOT \d+\b.{0,650}\. $/i.test(gap)) ||
      /^0+$/.test(apn) || (parcel[3] && !parcel[3].startsWith(parcel[1]))) {
    throw Error('Unrelated collateral street or APN');
  }
  const printed = [...text.matchAll(/\b(\d{3}-\d{2}-\d{3}[A-Z0-9])(?: ?\d)?\b/gi)];
  if (printed.some(m => m[1].toUpperCase() !== parcel[1].toUpperCase())) throw Error('Conflicting parcel numbers');
  const address = parseSitus(location[1]);
  const detail = captures.find(c => c.name === 'collateral-detail');
  if (!!detail !== !!(parcel[2] || parcel[3])) throw Error('Unexpected or missing county corroboration');
  if (detail) {
    const query = detail.request.multiValueQueryString?.parcel_ID;
    const county = cheerio.load(await readCapture(detail.name));
    const lot = [...text.matchAll(/\bLOT (\d+)\b/gi)];
    const countyLot = county('#lblLot').text().trim();
    if (detail.request.method !== 'GET' || detail.request.url !== 'https://app1.pinal.gov/Search/Parcel-Details.aspx' ||
        query?.length !== 1 || query[0] !== apn ||
        county('form#form1').attr('action') !== './Parcel-Details.aspx?parcel_ID=' + apn ||
        ['lblParcelNum', 'lblPropAddress', 'lblLot'].some(id => county('[id="' + id + '"]').length !== 1) ||
        county('#lblParcelNum').text().trim().replace(/-/g, '').toUpperCase() !== apn ||
        lot.length !== 1 || !/^\d+$/.test(countyLot) || Number(countyLot) !== Number(lot[0][1])) {
      throw Error('County parcel or legal lot does not corroborate notice');
    }
    const situs = parseSitus(county('#lblPropAddress').text());
    for (const key of Object.keys(address)) {
      if (key === 'plus_four_postal_code' && (!address[key] || !situs[key])) continue;
      if (address[key] !== situs[key]) throw Error('Conflicting county collateral ' + key);
    }
  }
  // A beneficiary label alone does not establish note ownership. Neither
  // the deed date nor the auction date is a note date. Redacted balances
  // leave only a dollar sign, so require a full amount before the next label.
  const principal = /\bOriginal Principal Balance(?: as shown on Deed of Trust)?: \$\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?) (?=(?:Name and Address of )?Current Beneficiary:)/i.exec(text);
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
  const document = input.capture_documents?.[name];
  if (!document || (detail && !input.capture_documents[detail.name])) throw Error('Expected embedded notice capture');
  await writeJson('source_http_request', request);
  await link('source_http_request_has_source_document', 'source_http_request', document);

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
  if (detail) {
    await writeJson('source_http_request_county', detail.request);
    await link('source_http_request_has_source_document', 'source_http_request_county', input.capture_documents[detail.name]);
    await link('parcel_has_source_http_request', 'parcel', 'source_http_request_county');
    await link('normalized_address_has_source_http_request', 'normalized_address', 'source_http_request_county');
  }
}
