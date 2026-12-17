const base = 'https://app.pascoclerk.com/appdot-public-sup-svcs-results-or-';

async function readPage(tools, start) {
  const body = 'instrStart=' + start + '&sort=instrument&dir=asc';
  const response = await tools.http.request({
    url: base + 'instrument-list-v2.asp?' + body, method: 'POST', body,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  if (response.status !== 200) throw Error('Pasco index HTTP ' + response.status);
  const $ = tools.cheerio.load(response.text());
  const rows = [];
  $('tr').each((_, tr) => {
    const cells = $(tr).children('td').map((_, td) => $(td).text().trim()).get();
    if (cells.length < 10 || !/^\d{10}$/.test(cells[3])) return;
    const date = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(cells[4]);
    if (!date || !fullDate(cells[4])) throw Error('Unknown Clerk date');
    rows.push({
      request_identifier: cells[3],
      recording_date: [date[3], date[1].padStart(2, '0'), date[2].padStart(2, '0')].join('-'),
      document: cells[8],
    });
  });
  if (!rows.length && !/no (?:records|results|documents|data|matches)/i.test($.text())) {
    throw Error('Unrecognized Pasco instrument index');
  }
  return rows;
}

// The Clerk indexes by sequential annual instrument, without a date filter.
// Locate the first day with a lower-bound search, then follow each page.
export async function list({ from, to, tools }) {
  const year = Number(from.slice(0, 4));
  if (year !== Number(to.slice(0, 4))) throw Error('Use one calendar year per search');
  let low = year * 1000000;
  let high = low + 1000000;
  while (high - low > 100) {
    const mid = Math.floor((low + high) / 2);
    const page = await readPage(tools, mid);
    if (!page.length || page[0].recording_date >= from) high = mid;
    else low = mid;
  }
  const rows = [];
  const gaps = [];
  let cursor = low;
  while (true) {
    const page = await readPage(tools, cursor);
    if (!page.length) {
      gaps.push('End of available index before next date could be confirmed');
      break;
    }
    for (const item of page) {
      const number = Number(item.request_identifier);
      if (number < cursor) throw Error('Pasco instrument index out of order');
      if (number > cursor && item.recording_date >= from) gaps.push('Missing instruments ' + cursor + '-' + (number - 1));
      if (item.recording_date > to) return { rows, truncated: gaps.length > 0, gaps };
      if (item.recording_date >= from && item.document === 'MORTGAGE') rows.push(item);
      cursor = number + 1;
    }
  }
  return { rows, truncated: true, gaps };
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

async function detail(tools, number) {
  const response = await tools.http.get(base + 'instr-detail-v2.asp?tbqs=' + number);
  if (response.status !== 200) throw Error('Pasco Clerk HTTP ' + response.status);
  const fields = recording(tools.cheerio.load(response.text()));
  if (fields.Instrument !== number) throw Error('Clerk instrument mismatch');
  return { response, fields };
}

export async function fetch({ input, tools }) {
  const number = input.request_identifier ?? input.instrument_number;
  const direct = Object.keys(input).length === 1;
  const listed = Object.keys(input).length === 3 && input.request_identifier && input.document === 'MORTGAGE' &&
    typeof input.recording_date === 'string';
  if ((!direct && !listed) || typeof number !== 'string' || !/^\d{10}$/.test(number)) {
    throw Error('Expected only a Clerk mortgage instrument or a Clerk list row');
  }
  const loan = await detail(tools, number);
  if (loan.fields.Document !== 'MORTGAGE' || (listed && fullDate(loan.fields.Date) !== input.recording_date)) {
    throw Error('Clerk mortgage type or date mismatch');
  }
  const purchase = await detail(tools, String(Number(number) - 1));
  const deed = purchase.fields;
  pair(deed, loan.fields);
  const root = 'https://search.pascopa.com/';
  const lookup = await tools.http.get(root + 'default.aspx?pid=orb&key=MSI&orb=' + deed.Book +
    '&orp=' + deed.Page + '&orsearch=Submit');
  if (lookup.status !== 200) throw Error('Appraiser deed lookup HTTP ' + lookup.status);
  const id = lookupParcel(tools.cheerio.load(lookup.text()), deed);
  const parcel = await tools.http.get(root + 'parcel.aspx?parcel=' + id);
  if (parcel.status !== 200) throw Error('Appraiser parcel HTTP ' + parcel.status);
  verifyCard(tools.cheerio.load(parcel.text()), id, deed);
  await tools.capture.save('instrument', loan.response);
  await tools.capture.save('purchase', purchase.response);
  await tools.capture.save('lookup', lookup);
  await tools.capture.save('parcel', parcel);
}
