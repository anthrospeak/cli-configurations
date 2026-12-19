const base = 'https://evolvepublic.infovisionsoftware.com/bryancounty/';
const url = base + 'default.aspx';
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (s) => clean(s).toUpperCase();
const validDay = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
const next = (d) =>
  new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10);
const us = (d) => d.replace(/^(\d{4})-(\d\d)-(\d\d)$/, '$2/$3/$1');
function action(el, re) {
  const target = /^javascript:__doPostBack\('([^']+)',''\)$/.exec(
    el.attr('href'),
  )?.[1];
  if (!target || !re.test(target) || el.length !== 1)
    throw Error('Ambiguous Evolve action');
  return target;
}
function results($, from, to) {
  const count = /^(\d+) permits? listed\.$/.exec(
    clean($('#LB_SearchItems').text()),
  );
  if (
    !count ||
    $('#TB_SearchText1').attr('value') !== us(from) ||
    $('#TB_SearchText2').attr('value') !== us(next(to)) ||
    $('#DL_SearchType option[selected]').attr('value') !== 'Date Range'
  )
    throw Error('Missing Bryan permit date results');
  const found = [],
    seen = new Set();
  $('#GV_SearchResults a[id^="GV_SearchResults_LBT_ResultsLine1_"]').each(
    (i, el) => {
      const title = /^(\d{9}) \(([^()]+)\)$/.exec(clean($(el).text()));
      const row = $(el).closest('tr');
      const street = clean(row.find('a[id*="ResultsLine2_"]').text());
      const target = action(
        row.find('a[id*="ResultsDetails_"]'),
        /^GV_SearchResults\$ctl\d+\$LBT_ResultsDetails$/,
      );
      if (!title || seen.has(title[1]))
        throw Error('Duplicate or malformed permit in Evolve');
      seen.add(title[1]);
      found.push({
        key: { from, to, permit_number: title[1], status: title[2], street },
        target,
      });
    },
  );
  if (Number(count[1]) !== found.length)
    throw Error('Incomplete results. Narrow the date range');
  return found;
}
function field($, table, label, optional = false) {
  const cells = $(table + ' tr')
    .filter((_, tr) => clean($(tr).find('td').first().text()) === label)
    .find('td');
  if (optional && cells.length === 0) return '';
  if (cells.length !== 2) throw Error('Missing or duplicate ' + label);
  return clean(cells.eq(1).text());
}
function detail($, key) {
  const site = field($, '#GV_PermitDetails', 'Site Address');
  const location = field($, '#GV_PermitDetails', 'Location Desc', true);
  const parcel = field($, '#GV_PermitGIS', 'Parcel No');
  const id = field($, '#GV_PermitDetails', 'ID');
  if (
    field($, '#GV_PermitDetails', 'Permit Num') !== key.permit_number ||
    !/^\d+$/.test(id) ||
    $('#PN_PermitDetails').attr('permit') !== id ||
    !/^[1-9]\d*[A-Z]? .+/i.test(site) ||
    upper(site) !== upper(key.street) ||
    (location && upper(location) !== upper(site)) ||
    !/^(?=.*[1-9])[A-Z0-9]+(?:[ -][A-Z0-9]+)*$/.test(parcel)
  )
    throw Error('Conflicting Bryan permit site, parcel or identity');
  const docs = $('#GV_PermitDocuments tr').filter(
    (_, tr) => clean($(tr).find('td').eq(2).text()) === 'Permit',
  );
  const target = action(
    docs.find('a[id*="PermitDocumentView_"]'),
    /^GV_PermitDocuments\$ctl\d+\$LBT_PermitDocumentView$/,
  );
  const certificates = $('#GV_PermitDocuments tr').filter(
    (_, tr) =>
      clean($(tr).find('td').eq(2).text()) ===
      'Permit Certificate of Occupancy',
  );
  if (
    $('#GV_PermitDocuments tr').find('a[id*="PermitDocumentView_"]').length !==
    1 + certificates.length
  )
    throw Error('Unreviewed permit attachments');
  const certificate = certificates.length
    ? {
        target: action(
          certificates.find('a[id*="PermitDocumentView_"]'),
          /^GV_PermitDocuments\$ctl\d+\$LBT_PermitDocumentView$/,
        ),
        date: clean(certificates.find('td').eq(1).text()),
      }
    : null;
  return {
    site,
    parcel,
    id,
    target,
    certificate,
    date: clean(docs.find('td').eq(1).text()),
  };
}
function documentUrl(html) {
  const paths = [
    ...html.matchAll(
      /window\.open\("(tempview\/\d+_(?:Report_Permit|PermitDocument_\d+)_\d+(?:pdf)?\.pdf)"/gi,
    ),
  ];
  if (paths.length !== 1) throw Error('Missing or ambiguous public permit PDF');
  return base + paths[0][1];
}
// Use the public form postbacks. Cookies stay in the invocation's HTTP client.
async function submit(tools, page, target, argument, values = {}) {
  const $ = tools.cheerio.load(page.text());
  const data = { __EVENTTARGET: target, __EVENTARGUMENT: argument, ...values };
  for (const name of [
    '__VIEWSTATE',
    '__VIEWSTATEGENERATOR',
    '__VIEWSTATEENCRYPTED',
    '__EVENTVALIDATION',
  ]) {
    const el = $('input[name="' + name + '"]');
    if (el.length !== 1) throw Error('Missing public Evolve form state');
    data[name] = el.attr('value') || '';
  }
  const response = await tools.http.request({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: Object.entries(data)
      .map(([k, v]) => k + '=' + encodeURIComponent(v))
      .join('&'),
  });
  if (response.status !== 200)
    throw Error('Evolve form HTTP ' + response.status);
  return response;
}
async function search(tools, from, to, params) {
  if (
    !validDay(from) ||
    !validDay(to) ||
    from > to ||
    Object.keys(params || {}).length
  )
    throw Error('Expected only dates');
  const home = await tools.http.get(url);
  if (home.status !== 200) throw Error('Evolve HTTP ' + home.status);
  const $ = tools.cheerio.load(home.text());
  const menu = $('a').filter((_, a) => clean($(a).text()) === 'Permit Search');
  const arg = /^javascript:__doPostBack\('BL_Menu','(\d+)'\)$/.exec(
    menu.attr('href'),
  )?.[1];
  if (!arg || menu.length !== 1) throw Error('Missing Bryan Permit Search');
  const form = await submit(tools, home, 'BL_Menu', arg);
  const dates = await submit(tools, form, 'DL_SearchType', '', {
    DL_SearchType: 'Date Range',
    TB_SearchText1: '',
    TB_SearchText2: '',
  });
  // Evolve uses an exclusive upper bound. Elephant's requested dates are inclusive.
  const values = {
    DL_SearchType: 'Date Range',
    TB_SearchText1: us(from),
    TB_SearchText2: us(next(to)),
  };
  const page = await submit(tools, dates, '', '', {
    ...values,
    BT_Search: 'Search',
  });
  return {
    page,
    values,
    found: results(tools.cheerio.load(page.text()), from, to),
  };
}
export async function list({ from, to, params, tools }) {
  const { found } = await search(tools, from, to, params);
  const rows = found.map((i) => i.key);
  return { rows, portal_total: rows.length, listed_count: rows.length };
}
export async function fetch({ input, params, tools }) {
  if (
    Object.keys(input || {})
      .sort()
      .join() !== 'from,permit_number,status,street,to' ||
    typeof input.permit_number !== 'string' ||
    !/^\d{9}$/.test(input.permit_number) ||
    typeof input.street !== 'string' ||
    typeof input.status !== 'string'
  )
    throw Error('Expected an unchanged Bryan permit row');
  const { page, values, found } = await search(
    tools,
    input.from,
    input.to,
    params,
  );
  const item = found.find((i) =>
    Object.keys(i.key).every((k) => input[k] === i.key[k]),
  );
  if (!item) throw Error('Permit does not match public list row');
  const record = await submit(tools, page, item.target, '', values);
  const info = detail(tools.cheerio.load(record.text()), item.key);
  const viewer = await submit(tools, record, info.target, '');
  const pdf = await tools.http.get(documentUrl(viewer.text()));
  if (
    pdf.status !== 200 ||
    String.fromCharCode(...pdf.body.slice(0, 5)) !== '%PDF-'
  )
    throw Error('No public permit PDF');
  const captures = { grid: page, detail: record, viewer, pdf };
  if (info.certificate) {
    const attachment = await submit(tools, viewer, info.certificate.target, '');
    const link = documentUrl(attachment.text());
    if (!link.includes('_PermitDocument_' + info.id + '_'))
      throw Error('Wrong occupancy attachment');
    const certificate = await tools.http.get(link);
    if (
      certificate.status !== 200 ||
      String.fromCharCode(...certificate.body.slice(0, 5)) !== '%PDF-'
    )
      throw Error('No public occupancy PDF');
    Object.assign(captures, { attachment, certificate });
  }
  for (const [name, response] of Object.entries(captures))
    await tools.capture.save(name, response);
}
