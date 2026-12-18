const base = 'https://app.pascoclerk.com/appdot-public-sup-svcs-results-or-';

async function readPage(tools, start) {
  const body = 'instrStart=' + start + '&sort=instrument&dir=asc';
  const response = await tools.http.request({
    url: base + 'instrument-list-v2.asp?' + body,
    method: 'POST',
    body,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  if (response.status !== 200) throw Error('Pasco index HTTP ' + response.status);
  const $ = tools.cheerio.load(response.text());
  const rows = [];
  $('tr').each((_, tr) => {
    const cells = $(tr)
      .children('td')
      .map((_, td) => $(td).text().trim())
      .get();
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
export async function list({ from, to, params, tools }) {
  if (Object.keys(params || {}).length) throw Error('Pasco list accepts dates only');
  if (
    ![from, to].every(
      (day) =>
        typeof day === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(day) &&
        Number.isFinite(Date.parse(day)) &&
        new Date(day).toISOString().slice(0, 10) === day,
    ) ||
    from > to
  ) {
    throw Error('Invalid recording date range');
  }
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
    if (Number(page.at(-1).request_identifier) < cursor) throw Error('Pasco index stopped advancing');
    for (const item of page) {
      const number = Number(item.request_identifier);
      if (number < cursor) throw Error('Pasco instrument index out of order');
      if (number > cursor && item.recording_date >= from)
        gaps.push('Missing instruments ' + cursor + '-' + (number - 1));
      if (item.recording_date > to) return { rows, truncated: gaps.length > 0, gaps };
      if (item.recording_date >= from && item.document === 'MORTGAGE') rows.push(item);
      cursor = number + 1;
    }
  }
  return { rows, truncated: true, gaps };
}

function recording($) {
  const fields = {};
  $('#orInstrumentDetails tr').each((_, row) => {
    const cells = $(row).children('td');
    const key = $(row).children('th').text().trim();
    if (key && cells.length === 1) {
      if (Object.hasOwn(fields, key)) throw Error('Duplicate Clerk field');
      fields[key] = cells.text().trim();
    }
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

const origin = 'https://app.pascoclerk.com/';

// The Clerk requires the operator to verify and open each individual image.
// Never submit the verification form, save its token, or construct an image URL.
async function image(tools, href) {
  const { page } = tools;
  if (!page)
    throw Error('Pasco requires a browser and human verification to open the recorded mortgage');
  await page.goto(origin + href);
  if (!page.url().startsWith(origin)) throw Error('Unexpected Pasco viewer origin');
  tools.logger.info('Complete Pasco human verification and choose Open Image in the attached tab.');
  // Re-read the public viewer after the operator navigates. Do not read the
  // challenge frame or allow the browser to follow an unrelated document.
  await page.waitForSelector(
    'object[data], embed[type="application/pdf"], iframe[src*=".pdf" i], iframe[src*="or-image" i]',
  );
  if (!page.url().startsWith(origin)) throw Error('Unexpected Pasco image origin');
  const urls = await page.evaluate(() => {
    const matches = new Set();
    const elements = document.querySelectorAll(
      'object[data], embed[type="application/pdf"], iframe[src*=".pdf" i], iframe[src*="or-image" i]',
    );
    for (const node of elements) {
      const raw = node.getAttribute('data') || node.getAttribute('src');
      const url = new URL(raw, location.href);
      if (url.origin === location.origin) matches.add(url.href);
    }
    if (document.contentType === 'application/pdf') matches.add(location.href);
    return [...matches];
  });
  if (urls.length !== 1 || !urls[0].startsWith(origin))
    throw Error('No unique Clerk-hosted mortgage PDF in Pasco viewer');
  const pdf = await page.fetch(urls[0]);
  if (
    pdf.status !== 200 ||
    !pdf.url.startsWith(origin) ||
    pdf.body.subarray(0, 5).toString() !== '%PDF-'
  ) {
    throw Error('Pasco did not return an original mortgage PDF after verification');
  }
  return pdf;
}

export async function fetch({ input, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    Object.keys(input).length !== 3 ||
    typeof input.request_identifier !== 'string' ||
    !/^\d{10}$/.test(input.request_identifier) ||
    input.document !== 'MORTGAGE' ||
    typeof input.recording_date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(input.recording_date)
  ) {
    throw Error('Expected an unchanged Pasco Clerk mortgage list row');
  }
  const number = input.request_identifier;
  const detail = await tools.http.get(base + 'instr-detail-v2.asp?tbqs=' + number);
  if (detail.status !== 200) throw Error('Pasco Clerk HTTP ' + detail.status);
  const $ = tools.cheerio.load(detail.text());
  const fields = recording($);
  if (
    fields.Instrument !== number ||
    fields.Document !== input.document ||
    fullDate(fields.Date) !== input.recording_date
  ) {
    throw Error('Clerk mortgage instrument, type or date mismatch');
  }
  const link = $('#orInstrumentDetails #viewDocBtn');
  const href = link.attr('href');
  const match =
    /^appdot-public-sup-svcs-form-or-image-validate-v2\.asp\?instrument=(\d+)&pageCt=(\d+)(?:&|$)/.exec(
      href,
    );
  if (
    link.length !== 1 ||
    !match ||
    match[1] !== number ||
    match[2] !== fields['# Pages'] ||
    Number(match[2]) < 1
  ) {
    throw Error('Missing or mismatched Clerk mortgage image link');
  }
  const document = await image(tools, href);
  await tools.capture.save('instrument', detail);
  await tools.capture.save('document', document);
}
