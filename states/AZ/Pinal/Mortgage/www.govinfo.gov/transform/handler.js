export const config = { timeoutMs: 240000 };

function isoDate(text) {
  const months = 'January February March April May June July August September October November December'.split(' ');
  const [name, day, year] = text.replace(',', '').split(' ');
  const month = months.findIndex(v => v.toLowerCase() === name.toLowerCase()) + 1;
  const date = year + '-' + String(month).padStart(2, '0') + '-' + day.padStart(2, '0');
  if (!month || new Date(date).toISOString().slice(0, 10) !== date) throw Error('Invalid court date');
  return date;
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

export async function handler({ input, readCaptureBytes, ocr, writeJson, writeRelationship }) {
  const orders = input.captures.captures;
  const { name, request } = orders[0] || {};
  const url = /^https:\/\/www\.govinfo\.gov\/content\/pkg\/(USCOURTS-azd-(\d+)_(\d{2})-cv-(\d+))\/pdf\/\1-\d+\.pdf$/.exec(request?.url);
  if (orders.length !== 1 || !url || request.method !== 'GET') throw Error('Expected one GovInfo Arizona order');
  const pages = ocr(readCaptureBytes(name));
  const header = /^Case (\d+):(\d{2})-cv-(\d+)\b.*?\bPage 1 of (\d+)\b/i.exec(pages[0]);
  if (!header || header[1] !== url[2] || header[2] !== url[3] || header[3] !== url[4] ||
      Number(header[4]) !== pages.length) throw Error('Missing, incomplete or mismatched civil order');
  const text = pages.join(' ').replace(/\s+/g, ' ');
  const recordings = [...text.matchAll(/On ([A-Za-z]+ \d{1,2}, \d{4}), the Deed(?: of Trust)? was recorded in the Pinal County Recorder['’]s Office as (?:\d{1,2} )?Instrument No\. (\d{4}-\d{6})\b/gi)];
  if (recordings.length !== 1) throw Error('Missing or ambiguous Pinal deed recording');
  const recording = recordings[0];
  const recorded = isoDate(recording[1]);
  if (recorded.slice(0, 4) !== recording[2].slice(0, 4)) throw Error('Inconsistent Pinal recording year');
  const context = text.slice(Math.max(0, recording.index - 1200), recording.index);
  // Require an explicit property in the same security clause. Recording
  // jurisdiction, party addresses and the sale venue cannot stand in for it.
  const security = [...context.matchAll(/\bPromissory Note was secured by a Deed of Trust (?:on|encumbering|covering) (?:the )?(?:real )?property (?:located at|commonly known as) ([\w .'#,-]{1,150}? (?:AZ|Arizona) \d{5}(?:-\d{4})?)(?=[.(] | \(|\.?$)/gi)];
  if (security.length !== 1 || context.match(/Promissory Note was secured/gi)?.length !== 1 ||
      /\b(?:another|other|second) (?:deed|property|loan)\b/i.test(context.slice(security[0].index))) {
    throw Error('Order lacks unambiguous collateral street for the recorded Pinal deed');
  }
  const address = parseSitus(security[0][1].replace(/ Arizona /i, ' AZ '));
  const execution = context.slice(0, security[0].index);
  const note = /On ([A-Za-z]+ \d{1,2}, \d{4}), Plaintiff and ([A-Z][A-Za-z ., &'-]{2,90}?) (?:\([^)]{1,50}\) )?executed a (?:\d{1,2} )?Promissory Note/i.exec(execution);
  const noteDate = note && execution.match(/\bexecuted a (?:\d{1,2} )?Promissory Note\b/gi)?.length === 1
    ? isoDate(note[1]) : null;
  if (noteDate && noteDate > recorded) throw Error('Note follows deed recording');
  const loan = {
    loan_identifier: '04021:' + recording[2],
    recording_date: recorded,
    // Co-signing a note alone does not establish who originated the loan.
    lender_name: null,
    note_date: noteDate,
    loan_purpose_type: noteDate && /credit line to (?:\d{1,2} )?purchase the property/i.test(execution.slice(note.index))
      ? 'Purchase' : null,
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
  const document = input.capture_documents?.[name];
  if (!document) throw Error('Expected embedded court order');
  await writeJson('source_http_request', request);
  await link('source_http_request_has_source_document', 'source_http_request', document);

  await writeJson('loan', loan);
  await writeJson('deed', { deed_type: 'Deed of Trust', instrument_number: recording[2] });
  await writeJson('normalized_address', address);
  await link('loan_has_deed', 'loan', 'deed');
  await link('loan_has_address', 'loan', 'normalized_address');
  for (const entity of ['loan', 'deed', 'normalized_address']) {
    await link(entity + '_has_source_http_request', entity, 'source_http_request');
  }
}
