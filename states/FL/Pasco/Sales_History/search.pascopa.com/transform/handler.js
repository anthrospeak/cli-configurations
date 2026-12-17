import * as cheerio from 'cheerio';

export async function handler({ input, readCapture, writeJson, writeRelationship }) {
  async function link(type, from, to) {
    await writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to });
  }

  async function source(name) {
    const capture = input.captures.captures.find((item) => item.name === name);
    const stem = 'source_http_request_' + name.replace(/-/g, '_');
    await writeJson(stem, capture.request);
    const document = input.capture_documents?.[name];
    if (document) await link('source_http_request_has_source_document', stem, document);
    return stem;
  }

  if (input.captures.captures.length !== 1) throw Error('Expected only the Pasco appraiser card');
  const $ = cheerio.load(await readCapture('parcel'));
  const id = $('#lblParcelID').text().trim();
  if (
    !/^\d{2}-\d{2}-\d{2}-[A-Z\d]{4}-[A-Z\d]{5}-[A-Z\d]{4}$/.test(id) ||
    (input.captures.request_identifier && input.captures.request_identifier.toUpperCase() !== id)
  ) {
    throw Error('Pasco parcel selection mismatch');
  }
  checkRequest(input, 'parcel', 'https://search.pascopa.com/parcel.aspx', { parcel: id });
  const request = await source('parcel');

  const description = $('#lblLegalDescription').text().trim();
  const legal = description && !description.endsWith('[...]') ? description : null;
  const plat = parsePlat(legal);
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
    subdivision: plat.subdivision,
  });
  await link('property_has_source_http_request', 'property', request);

  // Only a single physical address can establish the site.
  await writeJson('normalized_address', situs($));
  await link('property_has_address', 'property', 'normalized_address');
  await link('normalized_address_has_source_http_request', 'normalized_address', request);

  const [section, township, range] = id.split('-');
  await writeJson('location', {
    section,
    township: township + 'S',
    range: range + 'E',
    block: plat.block ?? null,
    lot: plat.lot,
  });
  await link('property_has_location', 'property', 'location');
  await link('location_has_source_http_request', 'location', request);

  const transfers = [];
  const records = new Map();
  for (const row of $('#tblSaleLines tbody tr').toArray()) {
    const cells = $(row).children('td');
    if (cells.length !== 5) continue;
    const date = $(row).children('th').text().trim();
    const type = cells.eq(1).text().trim();
    const amount = cells.last().text().trim();
    const href = cells.first().find('a').attr('href') || '';
    // Keep only references that appear on the appraiser's card. Never follow them.
    const number =
      /^https:\/\/app\.pascoclerk\.com\/public-pa-results-or-image-view\.asp\?instrument=(\d{10})$/i.exec(
        href,
      )?.[1];
    let file;
    if (number) {
      const signature = JSON.stringify([type, date, amount]);
      if (records.has(number)) {
        if (records.get(number) !== signature) throw Error('Conflicting Pasco sale references');
        continue;
      }
      records.set(number, signature);
      file = 'file_' + records.size;
      await writeJson(file, {
        name: 'Pasco ' + type + ' ' + number + ' (' + date + ')',
        original_url: href,
      });
      await link('property_has_file', 'property', file);
      await link('file_has_source_http_request', file, request);
    }
    if (!/\bdeed$/i.test(type) || !/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{2})?$/.test(amount)) continue;
    const price = Number(amount.replace(/[$,]/g, ''));
    if (!Number.isFinite(price) || price <= 0) continue;
    const iso = fullDate(date);
    const month = /^(0?[1-9]|1[0-2])\/(\d{4})$/.exec(date);
    if (!iso && !month) continue;
    // A month and year can order records but do not establish a transfer day.
    const period = iso ? iso.slice(0, 7) : month[2] + '-' + month[1].padStart(2, '0');
    transfers.push({ period, iso, price, file });
  }
  if (!transfers.length) throw Error('No priced deed on the Pasco parcel card');
  transfers.sort((a, b) => b.period.localeCompare(a.period));
  for (const [index, transfer] of transfers.entries()) {
    const sale = 'sales_history_' + (index + 1);
    await writeJson(sale, {
      ownership_transfer_date: transfer.iso,
      purchase_price_amount: transfer.price,
    });
    // The property relationship is singular. Preserve the other rows and source references.
    if (index === 0) await link('property_has_sales_history', 'property', sale);
    if (index === 0 && transfer.file) await link('sales_history_has_file', sale, transfer.file);
    await link('sales_history_has_source_http_request', sale, request);
  }
}

function parsePlat(legal) {
  const match = /^(.+?) PB \d+ PGS? \d+(?:-\d+)?(?: BLOCK (\w+))? LOT (\w+)(?: OR \d+ PG \d+)?$/i.exec(
    (legal || '').replace(/\s+/g, ' ').trim(),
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
  if (!street || !place || !/^3[34]\d{3}$/.test(place[2]))
    throw Error('Missing or unsupported Pasco physical address');
  const unit =
    /(?:,?\s+)(?:(?:APT|UNIT|SUITE|STE|LOT|BLDG)\.?(?:\s+|(?=#))#?\s*|#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/.exec(
      street,
    );
  if (unit) street = street.slice(0, unit.index);
  if (
    /\b(?:APT|UNIT|SUITE|STE|BLDG|LOT|UNKNOWN|UNASSIGNED|VACANT|TBD|UNDETERMINED)\b|[#;,]|\b(?:NO ADDRESS|NOT ASSIGNED|UNNAMED|NOT AVAILABLE)\b/.test(
      street,
    )
  ) {
    throw Error('Unsupported street or unit');
  }
  const tokens = street.split(' ');
  const number = tokens.shift();
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Missing unique street number');
  const direction = /^(?:N|E|S|W|NE|SE|NW|SW)$/;
  const pre = tokens.length > 1 && direction.test(tokens[0]) ? tokens.shift() : null;
  const post = tokens.length > 1 && direction.test(tokens[tokens.length - 1]) ? tokens.pop() : null;
  const suffixes = {
    BOULEVARD: 'Blvd',
    DRIVE: 'Dr',
    STREET: 'St',
    AVENUE: 'Ave',
    ROAD: 'Rd',
    LANE: 'Ln',
    COURT: 'Ct',
    WAY: 'Way',
    TERRACE: 'Ter',
    PLACE: 'Pl',
    HIGHWAY: 'Hwy',
    CIRCLE: 'Cir',
    TRAIL: 'Trl',
    PARKWAY: 'Pkwy',
    LOOP: 'Loop',
    PATH: 'Path',
  };
  for (const short of Object.values(suffixes)) suffixes[short.toUpperCase()] = short;
  const suffix = suffixes[tokens[tokens.length - 1]];
  if (suffix) tokens.pop();
  const name = tokens.join(' ');
  if (
    !/[A-Z]/.test(name) ||
    (/\b(?:STREET|ROAD|DRIVE|LANE|AVENUE|CIRCLE|COURT|WAY|BOULEVARD|ST|RD|DR|LN|AVE|CIR|CT|BLVD)\s+\d+[A-Z]?$/.test(
      name,
    ) &&
      !/^(?:STATE|COUNTY|US) ROAD \d+[A-Z]?$/.test(name))
  )
    throw Error('Ambiguous Pasco street');
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    city_name: place[1],
    state_code: 'FL',
    county_name: 'Pasco',
    country_code: 'US',
    postal_code: place[2],
    plus_four_postal_code: place[3] || null,
    route_number: null,
    unit_identifier: unit?.[1] || null,
  };
}

function situs(card) {
  const fields = card('[id="lblPhysicalAddress"]');
  const lines = (fields.html() || '')
    .split(/<br\s*\/?\s*>/i)
    .map((line) => cheerio.load(line).text().replace(/\s+/g, ' ').trim().toUpperCase())
    .filter(Boolean);
  if (fields.length !== 1 || lines.length !== 1) throw Error('Expected a unique Pasco situs');
  const match = /^(.+?),\s*([^,]+),?\s+FL\s+(\d{5}(?:-\d{4})?)$/.exec(lines[0]);
  if (!match) throw Error('Invalid Pasco situs');
  return address(match[1], match[2].trim() + ' FL ' + match[3]);
}

function checkRequest(input, name, url, expected) {
  const captures = input.captures.captures.filter((item) => item.name === name);
  const request = captures[0]?.request;
  if (
    captures.length !== 1 ||
    request?.url !== url ||
    request.method !== 'GET' ||
    !Object.entries(expected).every(
      ([key, value]) =>
        typeof value === 'string' &&
        value &&
        request.multiValueQueryString?.[key]?.length === 1 &&
        request.multiValueQueryString[key][0] === value,
    )
  ) {
    throw Error('Mismatched Pasco source: ' + name);
  }
}
