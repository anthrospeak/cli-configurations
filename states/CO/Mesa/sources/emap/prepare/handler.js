const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const valid = (id) => typeof id === 'string' && /^[1-9]\d{3}-\d{3}-\d{2}-\d{3}$/.test(id);
function address(raw) {
  const m =
    /^([1-9]\d{0,5}[A-Z]?) ([A-Z0-9 .'/\-]+?)(?: #([A-Z0-9-]+))?, ([A-Z][A-Z '-]*), CO (8\d{4})(?:-(\d{4}))?$/.exec(
      raw,
    );
  if (
    !m ||
    /^9{5}/.test(m[1]) ||
    /^(?:[-0]+)$/.test(m[3]) ||
    /\b(?:UNKNOWN|UNK|UNNAMED|NO NAME|UNASSIGNED|UNADDRESSED|NONE|NO SITE|NO SITUS|NO STREET|ADDRESS|VACANT|MULTIPLE|VARIOUS|TBD|TBA|PENDING|REDACTED|WITHHELD|CONFIDENTIAL|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|UNAVAILABLE|NULL|N A|NA|N\/A|PO BOX|P O BOX|LOT|UNIT|APT|STE|SUITE|BLDG|X{2,})\b/.test(
      raw.replaceAll('.', ''),
    )
  )
    throw Error('Missing or ambiguous Mesa situs');
  const words = m[2].split(' '),
    direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const suffix =
    'Ave Blvd Cir Ct Dr Hwy Ln Loop Pkwy Pl Rd St Ter Trl Way Path Pass Pt Run Vw Xing Grv Sq Cv Cres Aly'
      .split(' ')
      .find((s) => s.toUpperCase() === words.at(-1));
  if (suffix) words.pop();
  const pre = words.length > 1 && direction.test(words[0]) ? words.shift() : null;
  if (
    !words.length ||
    words.some((w) => direction.test(w) || !/^([A-Z0-9][A-Z0-9'.-]*|\d+\/\d+)$/.test(w)) ||
    (!suffix && !/^HIGHWAY \d+( AND \d+)?$/.test(m[2]))
  )
    throw Error('Unsupported street format');
  return {
    street_number: m[1],
    street_pre_directional_text: pre,
    street_name: words.join(' '),
    street_suffix_type: suffix || null,
    street_post_directional_text: null,
    unit_identifier: m[3] || null,
    route_number: null,
    city_name: m[4],
    state_code: 'CO',
    postal_code: m[5],
    plus_four_postal_code: m[6] || null,
    county_name: 'Mesa',
    country_code: 'US',
  };
}

const base = 'https://emap.mesacounty.us/assessor_lookup/';
const report = base + 'Assessor_Parcel_Report.aspx';
function identify($, id, account) {
  function field(key) {
    const n = $('[id="lbl_' + key + '"]');
    if (n.length !== 1) throw Error('Missing or repeated ' + key);
    return clean(n.text());
  }
  if (
    !valid(id) ||
    field('ParcelNumber') !== id ||
    !/^R\d{6,}$/.test(account) ||
    field('AccountNumber') !== account ||
    field('MultipleAddress')
  )
    throw Error('Wrong or ambiguous real property');
  const lines =
    field('Location') &&
    $('#lbl_Location')
      .html()
      .split(/<br\s*\/?>/i)
      .map(clean);
  if (lines.length !== 2) throw Error('No unique property address');
  const raw = lines.join(', ');
  return { field, raw, site: address(raw) };
}

async function acquireParcel({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    !valid(input.parcel_id) ||
    Object.keys(params || {}).length
  )
    throw Error('Only a Mesa parcel_id string is accepted');
  const id = input.parcel_id;
  const parse = (r) => {
    if (r.status !== 200) throw Error('Mesa assessor HTTP ' + r.status);
    return tools.cheerio.load(r.text());
  };
  // Keep form navigation transient. The linked report contains the parcel and all evidence.
  async function submit($, values) {
    const form = { RadioButtonList1: 'Parcel Number', ...values };
    for (const key of ['__VIEWSTATE', '__VIEWSTATEGENERATOR', '__EVENTVALIDATION']) {
      form[key] = $('form#form1 input[name="' + key + '"]').val();
      if (!form[key]) throw Error('Unexpected assessor search form');
    }
    const body = Object.entries(form)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&');
    return parse(
      await tools.http.request({
        url: base,
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
      }),
    );
  }
  const home = parse(await tools.http.get(base));
  const form = await submit(home, { __EVENTTARGET: 'RadioButtonList1$1', txtLocation: '' });
  if (!form('#btn_FindParcelNum').length) throw Error('Parcel search unavailable');
  const $ = await submit(form, {
    tbx_ParcelNum: id.replaceAll('-', ''),
    btn_FindParcelNum: 'Find Parcel',
  });
  const row = $('#gdv_ParcelResults tr').has('td');
  const cells = row.children('td');
  const link = row.find('a[href^="Assessor_Parcel_Report.aspx?Account="]');
  const account = /^Assessor_Parcel_Report\.aspx\?Account=(R\d{6,})$/.exec(link.attr('href'))?.[1];
  if (
    row.length !== 1 ||
    cells.length !== 5 ||
    clean(cells.eq(0).text()) !== id ||
    link.length !== 1 ||
    !account ||
    row.find('a[href="https://emap.mesacounty.us/viewer/?find=' + account + '"]').length !== 1
  )
    throw Error('Expected one exact assessor parcel');
  const response = await tools.http.request({
    method: 'GET',
    url: report,
    multiValueQueryString: { Account: [account] },
  });
  const { raw } = identify(parse(response), id, account);
  if (raw !== clean(cells.eq(1).text())) throw Error('Conflicting result and report situs');
  await tools.capture.save('parcel-' + id, response);
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
