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

  const fields = recording(cheerio.load(await readCapture('instrument')));
  const deed = recording(cheerio.load(await readCapture('purchase')));
  const number = fields.Instrument;
  pair(deed, fields);
  const clerk = 'https://app.pascoclerk.com/appdot-public-sup-svcs-results-or-instr-detail-v2.asp';
  checkRequest(input, 'instrument', clerk, { tbqs: number });
  checkRequest(input, 'purchase', clerk, { tbqs: deed.Instrument });
  if (input.captures.request_identifier && input.captures.request_identifier !== number) throw Error('Mortgage selection mismatch');
  checkRequest(input, 'lookup', 'https://search.pascopa.com/default.aspx', { pid: 'orb', orb: deed.Book, orp: deed.Page });
  const id = lookupParcel(cheerio.load(await readCapture('lookup')), deed);
  checkRequest(input, 'parcel', 'https://search.pascopa.com/parcel.aspx', { parcel: id });
  const card = cheerio.load(await readCapture('parcel'));
  verifyCard(card, id, deed);
  const location = situs(card);
  const request = await source('instrument');
  const parties = new Set(fields.second);
  // The index identifies parties, but does not label a lender, purpose or loan amount.
  const loan = {
    loan_identifier: '12101:' + number,
    recording_date: fullDate(fields.Date),
    lender_name: null, borrower_count: null, end_date: null, lien_priority_type: null, loan_amount: null,
    loan_closing_date: null, loan_purpose_type: null, mortgage_type: null, note_amount: null,
    note_date: null, note_rate_percent: null, occupancy: null, prepayment_penalty_indicator: null,
    mers_mortgage_identification_number: null, loan_term_months: null, interest_rate_type: null,
    trustee_name: null, property_address_as_written: null, condominium_rider_indicator: null,
    planned_unit_development_rider_indicator: null,
  };
  await writeJson('deed', {
    deed_type: 'Mortgage', instrument_number: number, book: fields.Book || undefined, page: fields.Page || undefined,
  });
  const addressSource = await source('parcel');
  await writeJson('normalized_address', location);
  await writeJson('parcel', { parcel_identifier: id });
  await writeJson('loan', loan);
  await link('parcel_has_source_http_request', 'parcel', addressSource);
  await link('parcel_has_source_http_request', 'parcel', await source('lookup'));
  await link('parcel_has_loan', 'parcel', 'loan');
  await link('loan_has_source_http_request', 'loan', await source('purchase'));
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

function recording($) {
  const fields = { first: [], second: [] };
  $('#orInstrumentDetails tr').each((_, row) => {
    const cells = $(row).children('td');
    const key = $(row).children('th').text().trim();
    if (key && cells.length === 1) {
      if (Object.hasOwn(fields, key)) throw Error('Duplicate Clerk field');
      fields[key] = cells.text().trim();
    }
    if (cells.eq(1).text().trim() === 'Party 1') fields.first.push(cells.eq(0).text().trim());
    if (cells.eq(1).text().trim() === 'Party 2') fields.second.push(cells.eq(0).text().trim());
  });
  return fields;
}

function fullDate(text) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!match) return null;
  const iso = match[3] + '-' + match[1].padStart(2, '0') + '-' + match[2].padStart(2, '0');
  const date = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

function pair(deed, loan) {
  if (deed.Document !== 'DEED / PROPERTY TRANSFER' || loan.Document !== 'MORTGAGE' ||
      ![deed, loan].every(item => /^\d{10}$/.test(item.Instrument) && fullDate(item.Date) &&
        /^(?:0?[1-9]|1[0-2]):[0-5]\d[AP]M$/.test(item.Time) &&
        [item.Book, item.Page, item['# Pages']].every(value => /^\d+$/.test(value) && Number(value) > 0)) ||
      Number(loan.Instrument) !== Number(deed.Instrument) + 1 ||
      deed.Date !== loan.Date || deed.Time !== loan.Time || deed.Book !== loan.Book ||
      Number(deed.Page) + Number(deed['# Pages']) !== Number(loan.Page) ||
      !loan.first.some(name => name && deed.second.includes(name)) ||
      !deed.Legal || loan.Legal !== deed.Legal || !/^LT\s*\d/i.test(deed.Legal)) {
    throw Error('No corroborating co-recorded deed for this mortgage');
  }
}

function lookupParcel($, deed) {
  const heading = /Official Records Book:\s*(\d+)\s+Page:\s*(\d+)/i.exec($('.searchtitle').text());
  const links = $('table.results a[href^="parcel.aspx?parcel="]');
  const id = /([0-9]{2}-[0-9]{2}-[0-9]{2}-[A-Z0-9]{4}-[A-Z0-9]{5}-[A-Z0-9]{4})$/.exec(links.text().trim())?.[1];
  if (!heading || Number(heading[1]) !== Number(deed.Book) || Number(heading[2]) !== Number(deed.Page) ||
      !/Displaying\s+1 record\b/i.test($.text()) || links.length !== 1 || !id) {
    throw Error('Expected one appraiser parcel for Clerk deed book and page');
  }
  return id;
}

function verifyCard(card, id, deed) {
  if (card('#lblParcelID').text().trim() !== id) throw Error('Mortgage parcel mismatch');
  const rows = card('#tblSaleLines tbody tr').toArray().filter(row =>
    card(row).children('td').first().find('a').attr('href') ===
      'https://app.pascoclerk.com/public-pa-results-or-image-view.asp?instrument=' + deed.Instrument);
  if (rows.length !== 1) throw Error('Expected unique deed on parcel card');
  const cells = card(rows[0]).children('td');
  const period = card(rows[0]).children('th').text().trim();
  const parts = cells.first().text().match(/\d+/g);
  const amount = cells.last().text().trim().replace(/^\$/, '').replace(/,/g, '');
  const month = /^(\d{1,2})\/(\d{4})$/.exec(period);
  if (parts?.length !== 2 || Number(parts[0]) !== Number(deed.Book) || Number(parts[1]) !== Number(deed.Page) ||
      !/^(?:Special )?Warranty Deed$/i.test(cells.eq(1).text().trim()) ||
      !/^\d+(?:\.\d+)?$/.test(amount) || Number(amount) <= 0 ||
      (month ? month[2] + '-' + month[1].padStart(2, '0') !== fullDate(deed.Date).slice(0, 7) :
        fullDate(period) !== fullDate(deed.Date))) throw Error('No matching priced warranty deed for recording period');

  // Clerk legal descriptions may omit a plat phase. Never relax lot or block.
  const legal = card('#lblLegalDescription').text().trim().replace(/\s+/g, ' ');
  const plat = /^(.+?) PB \d+ PGS? \d+(?:-\d+)?(?: BLOCK (\w+))? LOT (\w+)(?: OR (\d+) PG (\d+))?$/i.exec(legal);
  const indexed = /^LT\s*(\d+\w*) (?:BLK\s*(\w+) )?(.+)$/i.exec(deed.Legal);
  if (!plat || !indexed || indexed[1] !== plat[3] || indexed[2] !== plat[2] ||
      (plat[4] && (Number(plat[4]) !== Number(deed.Book) || Number(plat[5]) !== Number(deed.Page))) ||
      (indexed[3] !== plat[1] && indexed[3] !== plat[1].replace(/ (?:REPLAT|(?:SUBDIVISION )?(?:PHASES?|UNIT|PARCEL) \w+(?: AND \w+)?)$/i, ''))) {
    throw Error('Unverified subdivision, block or lot');
  }
}

function address(street, locality) {
  const place = /^([A-Z][A-Z .'\-]*?),?\s+FL\s+(\d{5})(?:-(\d{4}))?$/.exec(locality);
  if (!street || !place || !/^3[34]\d{3}$/.test(place[2])) throw Error('Missing or unsupported Pasco physical address');
  const unit = /(?:,?\s+)(?:(?:APT|UNIT|SUITE|STE|LOT|BLDG)\.?(?:\s+|(?=#))#?\s*|#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(street);
  if (unit) street = street.slice(0, unit.index);
  if (/\b(?:APT|UNIT|SUITE|STE|BLDG|LOT|UNKNOWN|UNASSIGNED|VACANT|TBD|UNDETERMINED)\b|[#;,]|\b(?:NO ADDRESS|NOT ASSIGNED|UNNAMED|NOT AVAILABLE)\b/.test(street)) {
    throw Error('Unsupported street or unit');
  }
  const tokens = street.split(' ');
  const number = tokens.shift();
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Missing unique street number');
  const direction = /^(?:N|E|S|W|NE|SE|NW|SW)$/;
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null;
  const post = tokens.length > 1 && direction.test(tokens[tokens.length - 1]) ? tokens.pop() : null;
  const suffixes = {
    BOULEVARD: 'Blvd', DRIVE: 'Dr', STREET: 'St', AVENUE: 'Ave', ROAD: 'Rd', LANE: 'Ln',
    COURT: 'Ct', WAY: 'Way', TERRACE: 'Ter', PLACE: 'Pl', HIGHWAY: 'Hwy', CIRCLE: 'Cir',
    TRAIL: 'Trl', PARKWAY: 'Pkwy', LOOP: 'Loop', PATH: 'Path',
  };
  for (const short of Object.values(suffixes)) suffixes[short.toUpperCase()] = short;
  const suffix = suffixes[tokens[tokens.length - 1]];
  if (suffix) tokens.pop();
  const name = tokens.join(' ');
  if (!/[A-Z]/.test(name) || /\b(?:STREET|ROAD|DRIVE|LANE|AVENUE|CIRCLE|COURT|WAY|BOULEVARD|ST|RD|DR|LN|AVE|CIR|CT|BLVD)\s+\d+[A-Z]?$/.test(name) &&
      !/^(?:STATE|COUNTY|US) ROAD \d+[A-Z]?$/.test(name)) throw Error('Ambiguous Pasco street');
  return {
    street_number: number, street_name: name, street_suffix_type: suffix || null,
    street_pre_directional_text: pre, street_post_directional_text: post,
    city_name: place[1], state_code: 'FL', county_name: 'Pasco', country_code: 'US',
    postal_code: place[2], plus_four_postal_code: place[3] || null, route_number: null, unit_identifier: unit?.[1] || null,
  };
}

function situs(card) {
  const fields = card('[id="lblPhysicalAddress"]');
  const lines = (fields.html() || '').split(/<br\s*\/?\s*>/i)
    .map(line => cheerio.load(line).text().replace(/\s+/g, ' ').trim().toUpperCase()).filter(Boolean);
  if (fields.length !== 1 || lines.length !== 1) throw Error('Expected a unique Pasco situs');
  const match = /^(.+?),\s*([^,]+),?\s+FL\s+(\d{5}(?:-\d{4})?)$/.exec(lines[0]);
  if (!match) throw Error('Invalid Pasco situs');
  return address(match[1], match[2].trim() + ' FL ' + match[3]);
}

function checkRequest(input, name, url, expected) {
  const captures = input.captures.captures.filter(item => item.name === name);
  const request = captures[0]?.request;
  if (captures.length !== 1 || request?.url !== url || request.method !== 'GET' ||
      !Object.entries(expected).every(([key, value]) => typeof value === 'string' && value &&
        request.multiValueQueryString?.[key]?.length === 1 && request.multiValueQueryString[key][0] === value)) {
    throw Error('Mismatched Pasco source: ' + name);
  }
}
