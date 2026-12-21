function situs(street, city = null, zip = null) {
  if (
    typeof street !== 'string' ||
    /\b(?:UNKNOWN|UNASSIGNED|UNADDRESSED|UNAVAILABLE|TBD|VACANT|NONE|NULL|N A|NO ADDRESS|NOT ASSIGNED|UNNAMED|UNDETERMINED|MULTIPLE|VARIOUS|UNK)\b/i.test(
      street,
    )
  )
    throw Error('Missing or placeholder situs');
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9 .'-]+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9-]+))?$/.exec(
    street.toUpperCase().trim().replace(/\s+/g, ' '),
  );
  if (!m || !/[A-Z]/.test(m[2]) || /\b(?:APT|UNIT|SUITE|STE|PO BOX|BOX|LOT)\b| \d+$/.test(m[2]))
    throw Error('Ambiguous site or unit');
  const parts = m[2].replace(/\./g, '').split(' ');
  const dir = /^(N|S|E|W|NE|SE|NW|SW)$/;
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null;
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null;
  const suffixes = {
    WK: 'Walk',
    TR: 'Trl',
    ROAD: 'Rd',
    STREET: 'St',
    DRIVE: 'Dr',
    CREEK: 'Crk',
    LANE: 'Ln',
    CIRCLE: 'Cir',
    COURT: 'Ct',
    AVENUE: 'Ave',
    BOULEVARD: 'Blvd',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    HIGHWAY: 'Hwy',
    WALK: 'Walk',
    PLACE: 'Pl',
  };
  for (const x of 'Crk Rd St Dr Ln Cir Way Ave Blvd Ct Pkwy Trl Hwy Walk Pl Pass Run Pt Sq Ter Cv Trce Loop Bnd Grv Path Vw Rdg'.split(
    ' ',
  ))
    suffixes[x.toUpperCase()] = x;
  const suffix = parts.length > 1 ? suffixes[parts.at(-1)] || null : null;
  if (suffix) parts.pop();
  if (!/[A-Z]/.test(parts.join(' '))) throw Error('Missing street name');
  if (
    city !== null &&
    (!/^[A-Z][A-Z '-]+$/i.test(city) || /^(?:UNKNOWN|NONE|TBD|NULL|UNASSIGNED|NA)$/i.test(city))
  )
    throw Error('Invalid situs city');
  if (zip !== null && !/^3\d{4}(-\d{4})?$/.test(zip)) throw Error('Invalid situs ZIP');
  return {
    country_code: 'US',
    county_name: 'Cherokee',
    state_code: 'GA',
    city_name: city?.toUpperCase() ?? null,
    postal_code: zip?.slice(0, 5) ?? null,
    plus_four_postal_code: zip?.slice(6) || null,
    street_number: m[1],
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
  };
}

const base = 'https://cherokeecountyga.gov/cherokeestatus/permit-applications-';
const endpoint = base + 'detail.php';
const types = {
  Building: 'GeneralBuilding',
  Mechanical: 'MechanicalHVAC',
  Electrical: 'Electrical',
  Plumbing: 'Plumbing',
  Driveway: 'DrivewayPermit',
  'Fire Prevention': 'FireProtectionSystem',
  Demolition: 'Demolition',
};
const clean = (s) => s.replace(/\s+/g, ' ').trim();
const validDate = (d) =>
  typeof d === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d;
const validNumber = (n) => typeof n === 'string' && /^PR\d{11}$/.test(n);
function day(text) {
  const m = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/.exec(text);
  if (!m) throw Error('Missing permit date');
  const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(m[1]) + 1;
  const date = m[3] + '-' + String(month).padStart(2, '0') + '-' + m[2].padStart(2, '0');
  if (!validDate(date)) throw Error('Bad date');
  return date;
}
function detail(html, load) {
  // The server can stop while rendering inspection schedules. Require all core permit sections.
  if (!html.includes('end subapplications') || /Fatal error/i.test(html.split('end subapplications')[0]))
    throw Error('Incomplete permit');
  const $ = load(html);
  function values(label) {
    return $('.container span.label')
      .filter((_, e) => clean($(e).text()) === label)
      .toArray()
      .map((e) => clean($(e).parent().clone().find('span.label').remove().end().text()));
  }
  function one(k) {
    const v = values(k);
    if (v.length !== 1) throw Error('Missing or conflicting ' + k);
    return v[0];
  }
  const permit_number = one('Application Number'),
    kind = one('Application Type'),
    date = day(one('Application Started')),
    issued = day(one('Issued'));
  if (
    !validNumber(permit_number) ||
    one('Jurisdiction') !== 'Cherokee County' ||
    !Object.hasOwn(types, kind) ||
    one('Status') !== 'Issued' ||
    issued < date ||
    one('Final')
  )
    throw Error('Not a supported issued Cherokee permit');
  const site = one('Address:');
  const parts =
    /^(.+) (Ball Ground|Holly Springs|Nelson|Waleska|Acworth|Canton|Woodstock|Jasper|Alpharetta|Roswell|Marietta|Cumming|White|Kennesaw|Talking Rock), GA\s*(3\d{4}(?:-\d{4})?)$/i.exec(
      site,
    );
  if (!parts) throw Error('Unresolved permit site');
  const address = situs(parts[1], parts[2], parts[3]);
  const parcel = one('Parcel:').replace(/ /g, '');
  const ids = /^(\d{2}[A-Z]\d{2}[A-Z]?\d{3}[A-Z]{0,2})(\d{2}-\d{4}-\d{4})$/.exec(parcel);
  if (!ids) throw Error('Unresolved Cherokee tax parcel');
  const improvement = {
    permit_number,
    application_received_date: date,
    permit_issue_date: issued,
    improvement_type: types[kind],
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
  };
  const description = one('Description');
  if (/^replac(?:e|ing|ement)\b/i.test(description)) improvement.improvement_action = 'Replacement';
  else if (/^repair(?:ing)?\b/i.test(description) && !/\breplac/i.test(description))
    improvement.improvement_action = 'Repair';
  const contractors = values('Contractor').filter(
    (n) =>
      !n.includes('/') &&
      /\b(?:LLC|INC|CORP|CONSTRUCTION|RENOVATIONS|ELECTRICAL|PLUMBING|HEATING|COOLING|MECHANICAL|ROOFING|BUILDERS)\b/i.test(
        n,
      ),
  );
  return { improvement, parcel_identifier: ids[1], address, kind, contractors };
}

const headers = { 'content-type': 'application/x-www-form-urlencoded' };
const form =
  '&descript=&contact_name=&street_address=&pin=&map=&filter=dateentered&sortorder=desc&bythis=';
export async function list({ from, to, params, tools }) {
  if (!validDate(from) || !validDate(to) || from > to || Object.keys(params ?? {}).length)
    throw Error('Use only application dates');
  const rows = [],
    seen = new Set();
  let last, boundary;
  // The public form offers a rolling 30-day report, newest application first.
  // Page until the lower bound has been crossed, including ties on page boundaries.
  for (let start = 0; start < 2000; start += 50) {
    const r = await tools.http.request({
      method: 'POST',
      url: base + 'report.php',
      headers,
      body: 'd=30&recordstart=' + start + '&application_number=' + form,
    });
    if (r.status !== 200) throw Error('Permit report HTTP ' + r.status);
    const $ = tools.cheerio.load(r.text());
    const cards = $('.cs-wrapper').toArray();
    if (!cards.length || cards.length > 51 || !$('form[name=prform]').length)
      throw Error(
        'Invalid permit report ' +
          [cards.length, $('form[name=prform]').length, r.text().length, $('title').text()],
      );
    for (const [index, card] of cards.entries()) {
      const number = clean($(card).find('#app a').text());
      const onclick = $(card).find('#app a').attr('onclick');
      function field(name) {
        const section = $(card)
          .find('span.label')
          .filter((_, e) => clean($(e).text()) === name);
        if (section.length !== 1) throw Error('Missing report field ' + name);
        return clean(section.parent().text().slice(name.length));
      }
      const date = field('Date Entered').replace(/^(\d{2})-(\d{2})-(\d{4})$/, '$3-$1-$2');
      if (!validDate(date) || (last && date > last)) throw Error('Invalid permit chronology');
      if (!last && Date.parse(date) - Date.parse(from) > 29 * 86400000)
        throw Error('Request outside recent 30-day report');
      // Adjacent pages overlap at row 51. Reject a shifting report.
      const signature = clean($(card).text());
      if (start && index === 0) {
        if (signature !== boundary) throw Error('Permit report changed during paging');
        continue;
      }
      boundary = signature;
      last = date;
      if (date < from || date > to || field('Status') !== 'Issued') continue;
      const kind = field('Type').replace(/\s*\([A-Z]+\)$/, '');
      if (!Object.hasOwn(types, kind)) continue;
      if (!validNumber(number) || onclick !== "details('" + number + "')" || seen.has(number))
        throw Error('Conflicting permit number');
      seen.add(number);
      rows.push({ permit_number: number, date, kind });
    }
    if (last < from || !$('#searchbar input[value^=next]').length) {
      if (last >= from && cards.length === 51) throw Error('Incomplete daily results');
      return { rows, listed_count: rows.length, portal_total: rows.length };
    }
    if (
      cards.length !== 51 ||
      $('#searchbar input[value^=next]').attr('onclick') !== "more('" + (start + 50) + "')"
    )
      throw Error('Unexpected permit pagination');
  }
  throw Error('Permit report page limit reached');
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(input).sort().join() !== 'date,kind,permit_number' ||
    !validNumber(input.permit_number) ||
    !validDate(input.date) ||
    typeof input.kind !== 'string' ||
    !Object.hasOwn(types, input.kind) ||
    Object.keys(params ?? {}).length
  )
    throw Error('Expected an unchanged issued permit row');
  const res = await tools.http.request({
    url: endpoint,
    method: 'POST',
    headers,
    body: 'application_number=' + input.permit_number + '&d=30&recordstart=0' + form,
  });
  if (res.status !== 200) throw Error('Permit detail HTTP ' + res.status);
  const { improvement, kind } = detail(res.text(), tools.cheerio.load);
  if (
    input.permit_number !== improvement.permit_number ||
    input.date !== improvement.application_received_date ||
    input.kind !== kind
  )
    throw Error('Permit row conflicts with detail');
  await tools.capture.save('permit', res);
}
