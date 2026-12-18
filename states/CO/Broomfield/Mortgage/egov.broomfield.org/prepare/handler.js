// Broomfield Recorder EagleWeb. The CLI cookie jar lasts only for the guest request sequence.
const root = 'https://egov.broomfield.org/recorder/';
const portal = root + 'eagleweb/';
const types = ['DT', 'MTG'];
const titles = /^(?:DEED OF TRUST|MORTGAGE)$/;
function day(date) {
  if (
    typeof date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw Error('Invalid date');
  return date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4);
}
async function post(tools, url, body) {
  const reply = await tools.http.request({
    url,
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });
  if (reply.status !== 302) throw Error('Unexpected Recorder response ' + reply.status);
  const location = reply.headers.location || reply.headers.Location;
  let redirect = new URL(Array.isArray(location) ? location[0] : location, url);
  redirect = new URL(redirect.href.replace(/^http:/, 'https:'));
  if (!redirect.href.startsWith(portal) || !/\/docSearch(?:Results)?\.jsp$/.test(redirect.pathname))
    throw Error('Unexpected guest redirect');
  const page = await tools.http.get(redirect.href);
  if (page.status !== 200) throw Error('Guest access unavailable');
  return tools.cheerio.load(page.text());
}
async function guest(tools, params) {
  if (params?.disclaimerApproved !== true || Object.keys(params).length !== 1)
    throw Error('Approve only the Broomfield Recorder public disclaimer');
  const greeting = await tools.http.get(root + 'web/');
  if (
    greeting.status !== 200 ||
    !/I Acknowledge/.test(greeting.text()) ||
    !/Broomfield County/.test(greeting.text())
  )
    throw Error('Review Recorder disclaimer');
  const page = await post(tools, root + 'web/loginPOST.jsp', 'guest=true');
  if (!page('form[name=docSearch]').length) throw Error('Guest search unavailable');
  return page;
}
function check(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'document,number,recorded' ||
    Object.values(row).some((x) => typeof x !== 'string') ||
    !/^DOC(?:\d+S\d+|C\d+)$/.test(row.document) ||
    !/^\d{10}$/.test(row.number) ||
    !day(row.recorded)
  )
    throw Error('Expected an unchanged EagleWeb mortgage row');
}
export async function list({ from, to, params, tools }) {
  day(from);
  day(to);
  if (from > to) throw Error('Reversed dates');
  const form = await guest(tools, params);
  const total = form('[name=docTypeTotal]').attr('value');
  if (
    !/^\d+$/.test(total) ||
    types.some(
      (code) =>
        !titles.test(
          form('option[value="' + code + '"]')
            .text()
            .trim(),
        ),
    )
  )
    throw Error('Recorder types changed');
  const rows = [];
  const seen = new Set();
  for (
    let date = from;
    date <= to;
    date = new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10)
  ) {
    const when = encodeURIComponent(day(date));
    const $ = await post(
      tools,
      portal + 'docSearchPOST.jsp',
      'docTypeTotal=' +
        total +
        types.map((code) => '&__search_select=' + code).join('') +
        '&RecordingDateIDStart=' +
        when +
        '&RecordingDateIDEnd=' +
        when,
    );
    const banner = $('.pagebanner').text().trim();
    if ($('.noResultsMessage').text().trim() === 'No results found') continue;
    const count = /^(\d+) items? found/i.exec(banner);
    const entries = $('#searchResultsTable > tbody > tr');
    if (!count || Number(count[1]) !== entries.length) throw Error('Incomplete Recorder result page');
    for (const tr of entries.toArray()) {
      const cells = $(tr).children('td');
      const heading = cells
        .eq(0)
        .text()
        .trim()
        .split(/\s*\n\s*/);
      const match = /^\.\.\/eagleweb\/viewDoc\.jsp\?node=(DOC\w+)$/.exec(
        cells.eq(1).find('a').first().attr('href'),
      );
      const record = { number: heading[1], document: match?.[1], recorded: date };
      check(record);
      if (
        !titles.test(heading[0]) ||
        heading.length !== 2 ||
        seen.has(record.number) ||
        !cells
          .eq(1)
          .text()
          .replace(/[�\s]+/g, ' ')
          .includes('Rec. Date: ' + day(date)) ||
        cells.eq(2).find('a').first().attr('href') !== attachment(record)
      )
        throw Error('Conflicting Recorder listing');
      seen.add(record.number);
      rows.push(record);
    }
  }
  return { rows, portalTotal: rows.length };
}
function attachment(row) {
  return (
    'viewAttachment.jsp?docName=' + row.number + '&id=' + row.document + '.A0&parent=' + row.document
  );
}
export async function fetch({ input, params, tools }) {
  check(input);
  await guest(tools, params);
  const page = await tools.http.get(portal + attachment(input));
  const $ = tools.cheerio.load(page.text());
  const src =
    'downloads/' +
    input.number +
    '?id=' +
    input.document +
    '.A0&parent=' +
    input.document +
    '&preview=false&noredirect=true';
  const view = await tools.http.get(portal + 'viewDoc.jsp?node=' + input.document);
  const info = tools.cheerio
    .load(view.text())('body')
    .text()
    .replace(/[�\s]+/g, ' ');
  if (
    page.status !== 200 ||
    view.status !== 200 ||
    !info.includes('Document Number' + input.number + ' ') ||
    !info.includes('Recording Date' + day(input.recorded) + ' ') ||
    !['DEED OF TRUST', 'MORTGAGE'].some((type) =>
      info.includes('document. ' + type + ' - ' + input.number + ' '),
    ) ||
    !$('[src]')
      .toArray()
      .some((el) => $(el).attr('src') === src)
  )
    throw Error('No matching original instrument');
  const pdf = await tools.http.get(portal + src);
  if (pdf.status !== 200 || String.fromCharCode(...pdf.body.slice(0, 5)) !== '%PDF-')
    throw Error('Missing original PDF');
  await tools.capture.save('recording-' + input.number + '-' + input.recorded, pdf);
}
