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
    if (!date) throw Error('Unknown Clerk date');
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

async function detail(tools, number) {
  const response = await tools.http.get(base + 'instr-detail-v2.asp?tbqs=' + number);
  if (response.status !== 200) throw Error('Pasco Clerk HTTP ' + response.status);
  const fields = recording(tools.cheerio.load(response.text()));
  if (fields.Instrument !== number) throw Error('Clerk instrument mismatch');
  return { response, fields };
}

export async function fetch({ input, tools }) {
  const id = input.parcel_id ?? input.parcel?.parcel_identifier ?? input.request_identifier;
  if (typeof id === 'string' && /^\d{2}-\d{2}-\d{2}-[A-Z0-9]{4}-[A-Z0-9]{5}-[A-Z0-9]{4}$/.test(id)) {
    const response = await tools.http.get('https://search.pascopa.com/parcel.aspx?parcel=' + id);
    if (response.status !== 200) throw Error('Pasco appraiser HTTP ' + response.status);
    const card = tools.cheerio.load(response.text());
    if (card('#lblParcelID').text().trim() !== id) throw Error('Appraiser parcel mismatch');
    const sale = purchase(card);
    const deed = await detail(tools, sale.number);
    const loan = await detail(tools, String(Number(sale.number) + 1));
    verifyPurchase(card, deed.fields, loan.fields);
    const specified = input.instrument_number ?? input.instrumentNumber;
    if (specified && specified !== loan.fields.Instrument) throw Error('Requested mortgage mismatch');
    await tools.capture.save('parcel', response);
    await tools.capture.save('purchase', deed.response);
    await tools.capture.save('instrument', loan.response);
    return;
  }

  const number = input.instrument_number ?? input.instrumentNumber ?? input.request_identifier;
  if (input.parcel_id || input.parcel || typeof number !== 'string' || !/^\d{10}$/.test(number)) {
    throw Error('Expected a dashed Pasco parcel ID or a ten-digit recording instrument');
  }
  const loan = await detail(tools, number);
  if (loan.fields.Document !== 'MORTGAGE') throw Error('Clerk record is not a mortgage');
  await tools.capture.save('instrument', loan.response);
}
