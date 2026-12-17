import * as cheerio from 'cheerio';

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }

  async function source(name) {
    const capture = input.captures.captures.find(item => item.name === name);
    const stem = 'source_http_request_' + name.replace(/-/g, '_');
    await writeJson(stem, capture.request);
    const document = input.capture_documents?.[name];
    if (document) await link('source_http_request_has_source_document', stem, document);
    return stem;
  }

  const $ = cheerio.load(await readCapture('instrument'));
  const fields = recording($);
  const parties = new Set(fields.second);
  const number = input.captures.captures.find(item => item.name === 'instrument').request.multiValueQueryString.tbqs[0];
  if (fields.Document !== 'MORTGAGE' || !/^\d{10}$/.test(number) || fields.Instrument !== number) {
    throw Error('Clerk mortgage instrument mismatch');
  }
  const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(fields.Date);
  if (!date) throw Error('Missing Clerk recording date');
  const request = await source('instrument');

  // Party 2 can be a nominee rather than the originating lender. Do not count
  // indexed names as borrowers or treat recording fees as principal.
  const [mortgagee] = parties;
  const lender = parties.size === 1 && /\b(?:BANK|CREDIT UNION|MORTGAGE|LENDING|HOME LOANS)\b/i.test(mortgagee) &&
    !/MORTGAGE ELECTRONIC REGISTRATION|\bMERS\b|NOMINEE|TRUSTEE/i.test(mortgagee) ? mortgagee : null;
  const loan = {
    loan_identifier: '12101:' + number,
    recording_date: date[3] + '-' + date[1].padStart(2, '0') + '-' + date[2].padStart(2, '0'),
    lender_name: lender, borrower_count: null, end_date: null, lien_priority_type: null, loan_amount: null,
    loan_closing_date: null, loan_purpose_type: null, mortgage_type: null, note_amount: null,
    note_date: null, note_rate_percent: null, occupancy: null, prepayment_penalty_indicator: null,
    mers_mortgage_identification_number: null, loan_term_months: null, interest_rate_type: null,
    trustee_name: null, property_address_as_written: null, condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  };
  await writeJson('deed', {
    deed_type: 'Mortgage', instrument_number: number, book: fields.Book || undefined, page: fields.Page || undefined,
  });
  let addressSource = request;
  if (input.captures.captures.some(item => item.name === 'parcel')) {
    const card = cheerio.load(await readCapture('parcel'));
    const id = card('#lblParcelID').text().trim();
    const capture = input.captures.captures.find(item => item.name === 'parcel');
    if (!id || capture.request.multiValueQueryString.parcel[0] !== id ||
        (input.parcel && input.parcel.parcel_identifier !== id)) throw Error('Mortgage parcel mismatch');
    verifyPurchase(card, recording(cheerio.load(await readCapture('purchase'))), fields);
    // Only the verified paid deed and co-recorded instrument establish the purchase purpose.
    loan.loan_purpose_type = 'Purchase';
    addressSource = await source('parcel');
    const line = card('#lblPhysicalAddress').html()?.split(/<br\s*\/?\s*>/i)[0] || '';
    const [street, ...place] = cheerio.load(line).text().replace(/\s+/g, ' ').trim().toUpperCase().split(/,\s*/);
    await writeJson('normalized_address', address(street, place.join(' ')));
    await writeJson('parcel', { parcel_identifier: id });
    await link('parcel_has_source_http_request', 'parcel', addressSource);
  } else {
    if (input.parcel) throw Error('Missing mortgage parcel evidence');
    // Standalone recordings establish jurisdiction only.
    await writeJson('normalized_address', {
      county_name: 'Pasco', state_code: 'FL', country_code: 'US', street_number: null, street_name: null,
      city_name: null, postal_code: null, plus_four_postal_code: null, route_number: null, unit_identifier: null,
      street_suffix_type: null, street_pre_directional_text: null, street_post_directional_text: null,
    });
  }
  await writeJson('loan', loan);
  if (loan.loan_purpose_type === 'Purchase') {
    await link('parcel_has_loan', 'parcel', 'loan');
    await link('loan_has_source_http_request', 'loan', await source('purchase'));
  }
  // Preserve indexed organizations even when multiple parties or a nominee
  // prevent identifying a unique lender. Never treat an individual as a company.
  let index = 0;
  for (const party of parties) {
    if (!/\b(?:BANK|CREDIT UNION|LLC|INC|CORP|CORPORATION|LTD)\b/i.test(party)) continue;
    const stem = 'company_' + (++index);
    await writeJson(stem, { name: party, sunbiz_document_number: null });
    await link('company_has_loan', stem, 'loan');
    await link('company_has_source_http_request', stem, request);
  }
  await link('loan_has_deed', 'loan', 'deed');
  await link('loan_has_address', 'loan', 'normalized_address');
  await link('normalized_address_has_source_http_request', 'normalized_address', addressSource);
  await link('loan_has_source_http_request', 'loan', request);
  await link('deed_has_source_http_request', 'deed', request);
}

// Adjacent instrument numbers alone are not evidence of a parcel match.
// Require a linked deed, identical lot/block/subdivision in both filings,
// contiguous pages, same recording time and at least one common indexed party.
function recording($) {
  const fields = { first: [], second: [] };
  $('#orInstrumentDetails tr').each((_, row) => {
    const cells = $(row).children('td');
    const key = $(row).children('th').text().trim();
    if (key && cells.length === 1) fields[key] = cells.text().trim();
    if (cells.eq(1).text().trim() === 'Party 1') fields.first.push(cells.eq(0).text().trim());
    if (cells.eq(1).text().trim() === 'Party 2') fields.second.push(cells.eq(0).text().trim());
  });
  return fields;
}

function purchase($) {
  for (const row of $('#tblSaleLines tbody tr').toArray()) {
    const cells = $(row).children('td');
    const href = cells.first().find('a').attr('href') || '';
    const number = /[?&]instrument=(\d{10})\b/.exec(href)?.[1];
    const price = Number(cells.last().text().replace(/[$,]/g, ''));
    const parts = cells.first().text().match(/\d+/g);
    if (number && price > 0 && /warranty deed/i.test(cells.eq(1).text()) && parts?.length === 2) {
      return { number, book: Number(parts[0]), page: Number(parts[1]) };
    }
  }
  throw Error('No linked priced warranty deed');
}

function verifyPurchase(card, deed, loan) {
  const sale = purchase(card);
  const legal = card('#lblLegalDescription').text().trim().replace(/\s+/g, ' ');
  // An optional trailing OR reference must identify the same deed. The
  // Clerk sometimes omits the final REPLAT from both indexed legal names.
  const parcel = /^(.+?) PB \d+ PG \d+ BLOCK (\w+) LOT (\w+)(?: OR (\d+) PG (\d+))?$/i.exec(legal);
  const indexed = /^LT\s*(\w+) BLK\s*(\w+) (.+)$/i.exec(deed.Legal);
  if (!parcel || !indexed || indexed[1] !== parcel[3] || indexed[2] !== parcel[2] ||
      (indexed[3] !== parcel[1] && indexed[3] + ' REPLAT' !== parcel[1]) ||
      (parcel[4] && (Number(parcel[4]) !== sale.book || Number(parcel[5]) !== sale.page)) ||
      loan.Legal !== deed.Legal) throw Error('Unverified subdivision, block or lot');
  if (deed.Document !== 'DEED / PROPERTY TRANSFER' || deed.Instrument !== sale.number ||
      Number(deed.Book) !== sale.book || Number(deed.Page) !== sale.page ||
      loan.Document !== 'MORTGAGE' || Number(loan.Instrument) !== Number(sale.number) + 1 ||
      !deed.Date || !deed.Time || deed.Date !== loan.Date || deed.Time !== loan.Time || deed.Book !== loan.Book ||
      Number(deed.Page) + Number(deed['# Pages']) !== Number(loan.Page) ||
      !loan.first.some(name => name && deed.second.includes(name))) {
    throw Error('No confirmed co-recorded purchase mortgage');
  }
}

function address(street, locality) {
  const place = /^([A-Z '\-]+?),?\s+FL\s+(\d{5})(?:-(\d{4}))?$/.exec(locality);
  if (!street || !place) throw Error('Missing or unsupported Pasco physical address');
  const tokens = street.split(' ');
  const number = /^\d+[A-Z]?(?:-\d+)?$/.test(tokens[0]) ? tokens.shift() : null;
  const direction = /^(?:N|E|S|W|NE|SE|NW|SW)$/;
  const pre = direction.test(tokens[0]) ? tokens.shift() : null;
  const post = direction.test(tokens[tokens.length - 1]) ? tokens.pop() : null;
  const suffixes = {
    BOULEVARD: 'Blvd', DRIVE: 'Dr', STREET: 'St', AVENUE: 'Ave', ROAD: 'Rd', LANE: 'Ln',
    COURT: 'Ct', WAY: 'Way', TERRACE: 'Ter', PLACE: 'Pl', HIGHWAY: 'Hwy', CIRCLE: 'Cir',
    TRAIL: 'Trl', PARKWAY: 'Pkwy', LOOP: 'Loop', PATH: 'Path',
  };
  const suffix = tokens.length > 1 && suffixes[tokens[tokens.length - 1]];
  if (suffix) tokens.pop();
  if (!tokens.length) throw Error('No Pasco street name');
  return {
    street_number: number, street_name: tokens.join(' '), street_suffix_type: suffix || null,
    street_pre_directional_text: pre, street_post_directional_text: post,
    city_name: place[1], state_code: 'FL', county_name: 'Pasco', country_code: 'US',
    postal_code: place[2], plus_four_postal_code: place[3] || null, route_number: null, unit_identifier: null,
  };
}
