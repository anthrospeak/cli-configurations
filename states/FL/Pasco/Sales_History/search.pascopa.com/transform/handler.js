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

  const $ = cheerio.load(await readCapture('parcel'));
  const id = $('#lblParcelID').text().trim();
  if (!/^\d{2}-\d{2}-\d{2}-[A-Z\d]{4}-[A-Z\d]{5}-[A-Z\d]{4}$/.test(id) ||
      (input.captures.request_identifier && input.captures.request_identifier.toUpperCase() !== id)) {
    throw Error('Pasco parcel selection mismatch');
  }
  checkRequest(input, 'parcel', 'https://search.pascopa.com/parcel.aspx', { parcel: id });
  const request = await source('parcel');

  const description = $('#lblLegalDescription').text().trim();
  const legal = description && !description.endsWith('[...]') ? description : null;
  const plat = parsePlat(legal);
  await writeJson('property', {
    parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: legal, subdivision: plat.subdivision,
  });
  await link('property_has_source_http_request', 'property', request);

  // Only a single physical address can establish the site.
  await writeJson('normalized_address', situs($));
  await link('property_has_address', 'property', 'normalized_address');
  await link('normalized_address_has_source_http_request', 'normalized_address', request);

  const [section, township, range] = id.split('-');
  await writeJson('location', { section, township: township + 'S', range: range + 'E', block: plat.block ?? null, lot: plat.lot });
  await link('property_has_location', 'property', 'location');
  await link('location_has_source_http_request', 'location', request);

  const deed = cheerio.load(await readCapture('deed'));
  const fields = {};
  deed('#orInstrumentDetails tr').each((_, tr) => {
    const key = deed(tr).children('th').text().trim();
    if (!key || deed(tr).children('td').length !== 1) return;
    if (Object.hasOwn(fields, key)) throw Error('Duplicate transfer field');
    fields[key] = deed(tr).children('td').text().trim();
  });
  const recording = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(fields.Date);
  const number = fields.Instrument;
  checkRequest(input, 'deed', 'https://app.pascoclerk.com/appdot-public-sup-svcs-results-or-instr-detail-v2.asp', { tbqs: number });
  if (!recording || !fullDate(fields.Date) || fields.Document !== 'DEED / PROPERTY TRANSFER' || !/^\d{10}$/.test(number)) {
    throw Error('Invalid Clerk transfer record');
  }
  const rows = $('#tblSaleLines tbody tr').toArray();
  const linked = row => /^https:\/\/app\.pascoclerk\.com\/public-pa-results-or-image-view\.asp\?instrument=(\d{10})$/i
    .exec($(row).children('td').first().find('a').attr('href') || '')?.[1];
  if (rows.filter(row => linked(row) === number).length !== 1) throw Error('Missing or duplicate deed link');
  const seen = new Set([number]);
  for (const row of rows) {
    const cells = $(row).children('td');
    const href = cells.first().find('a').attr('href') || '';
    const other = linked(row);
    if (!other || seen.has(other)) continue;
    seen.add(other);
    const date = $(row).children('th').text().trim();
    const stem = 'file_' + seen.size;
    await writeJson(stem, {
      name: 'Pasco ' + cells.eq(1).text().trim() + ' ' + other + ' (' + date + ')', original_url: href,
    });
    await link('property_has_file', 'property', stem);
    await link('file_has_source_http_request', stem, request);

    // Additional records can be dated only when the source supplies the full day.
    const iso = fullDate(date);
    const price = cells.last().text().trim().replace(/[$,]/g, '');
    if (!/deed$/i.test(cells.eq(1).text().trim()) || !iso || !/^\d+(?:\.\d+)?$/.test(price) || Number(price) <= 0) continue;
    const sale = 'sales_history_' + seen.size;
    await writeJson(sale, { ownership_transfer_date: iso, purchase_price_amount: Number(price) });
    await link('sales_history_has_source_http_request', sale, request);
  }
  for (const row of rows) {
    const cells = $(row).children('td');
    if (linked(row) !== number) continue;
    const amount = cells.last().text().trim().replace(/[$,]/g, '');
    const period = $(row).children('th').text().trim();
    const date = /^(\d{1,2})\/(\d{4})$/.exec(period);
    const sameDate = date ? Number(date[1]) === Number(recording[1]) && date[2] === recording[3] :
      fullDate(period) === fullDate(fields.Date);
    const bookPage = cells.first().text().match(/\d+/g);
    if (!sameDate || !/^\d+$/.test(fields.Book) || !/^\d+$/.test(fields.Page) || !/deed$/i.test(cells.eq(1).text().trim()) || bookPage?.length !== 2 ||
        Number(bookPage?.[0]) !== Number(fields.Book) || Number(bookPage?.[1]) !== Number(fields.Page) ||
        !/^\d+(?:\.\d+)?$/.test(amount) || Number(amount) <= 0) {
      throw Error('Appraiser and recorded transfer do not agree');
    }

    // A recording day cannot supply the missing day of a month-only sale.
    const clerk = await source('deed');
    await writeJson('sales_history', {
      ownership_transfer_date: fullDate(period),
      purchase_price_amount: Number(amount),
    });
    await writeJson('file', {
      name: 'Pasco recorded property transfer ' + number,
      original_url: 'https://app.pascoclerk.com/appdot-public-sup-svcs-results-or-instr-detail-v2.asp?tbqs=' + number,
    });
    await link('property_has_file', 'property', 'file');
    await link('file_has_source_http_request', 'file', clerk);
    await link('property_has_sales_history', 'property', 'sales_history');
    await link('sales_history_has_file', 'sales_history', 'file');
    await link('sales_history_has_source_http_request', 'sales_history', clerk);
    await link('sales_history_has_source_http_request', 'sales_history', request);
    return;
  }
  throw Error('Clerk instrument missing from parcel card');
}

function parsePlat(legal) {
  const match = /^(.+?) PB \d+ PGS? \d+(?:-\d+)?(?: BLOCK (\w+))? LOT (\w+)(?: OR \d+ PG \d+)?$/i.exec(
    (legal || '').replace(/\s+/g, ' ').trim()
  );
  return match ? { subdivision: match[1], block: match[2], lot: match[3] } : {};
}

function fullDate(text) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!match) return null;
  const iso = match[3] + '-' + match[1].padStart(2, '0') + '-' + match[2].padStart(2, '0');
  const date = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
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
