// Pueblo Regional Building Department. Use the report's issued date and
// permit number to identify the record in both of its public detail views.
const base = 'https://www.prbd.com/';
const clean = x => String(x ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
const day = d => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d) &&
  d >= '1996-01-01' && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
const valid = n => typeof n === 'string' && /^(?!0+$)\d{7}$/.test(n);
function post(path, body) {
  return {url: base + path, method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'}, body};
}
function report(from, to) {
  return post('reports/buildingreport.php', 'startyear=' + from + '&endyear=' + to);
}
function requests(id, issued) {
  return {
    report: report(issued, issued),
    permit: post('searches/permitsearch.php', 'pno=' + id + '&streetno=&unit=&street=&contrid='),
    status: post('searches/inspectionsearch2.php', 'xc=+&pno=' + id),
  };
}
function readReport($, from, to) {
  const blocks = $('div.story pre').toArray();
  const totals = $('div.story strong').toArray().map(x => clean($(x).text()));
  if (blocks.length !== 5 || totals.length !== 10) throw Error('Missing permit report sections');
  const rows = new Map();
  blocks.forEach((b, i) => {
    const lines = $(b).text().split(/\r?\n/).filter(x => x.trim());
    if (String(lines.length) !== totals[2*i]) throw Error('Incomplete permit report');
    for (const line of lines) {
      const parts = line.split(';').map(clean);
      const [id, , number, unit, street, contractor, work, , date] = parts;
      const issued = date?.replace(/^(\d\d)\/(\d\d)\/(\d{4})$/, '$3-$1-$2');
      if (parts.length !== 9 || !valid(id) || rows.has(id) || !day(issued) || issued < from || issued > to)
        throw Error('Ambiguous permit or date in building report');
      rows.set(id, {id, issued, number, unit, street, contractor, work});
    }
  });
  return rows;
}
function verifyPermit($, r) {
  const headings = $('h2').toArray().map(h => clean($(h).text())).filter(t => t.startsWith('SEARCH RESULTS FOR'));
  if (headings.length !== 1 || headings[0] !== 'SEARCH RESULTS FOR ' + r.id + '...')
    throw Error('Conflicting search result identifier');
  const tables = $('table').toArray().filter(t => clean($(t).find('td').first().text()) === 'PERMIT NO.');
  const rows = $(tables[0]).find('tr');
  const cols = rows.eq(1).find('td');
  const fields = cols.toArray().map(x => clean($(x).text()));
  const [id, number, unit, street, issued, , desc, , contractor, phone] = fields;
  if (tables.length !== 1 || rows.length !== 2 || cols.length !== 10 ||
      cols.find('input[name=pno]').length !== 1 || cols.find('input[name=pno]').attr('value') !== r.id ||
      id !== r.id || number !== r.number || unit !== r.unit || street !== r.street || issued !== r.issued ||
      !r.work || !desc.startsWith(r.work) || contractor !== r.contractor)
    throw Error('Conflicting permit detail');
  return phone;
}
function record($, r) {
  const panel = $('#tabs > div').toArray().filter(x => $(x).attr('id') === r.id);
  const table = $(panel[0]).find('table');
  const row = table.find('tr').first();
  const head = row.find('td').first().clone();
  head.find('br').replaceWith('|');
  const m = /^ADDRESS: *\| *([^|]+?) *\| *([^|]+?) *\|[ |]*PERMIT: *(\d+) *\|[ |]*WORKCLASS: *([^|]+?) *\|[ |]*CONTRACTOR: *([^|]*)\|[ |]*ISSUANCE DATE: *(\d{4}-\d\d-\d\d) *PERMIT STATUS: *([^|]+?) *\|$/.exec(clean(head.text()));
  if (panel.length !== 1 || table.length !== 1 || !m || m[3] !== r.id || m[4] !== r.work ||
      clean(m[5]) !== r.contractor || m[6] !== r.issued || row.find('input[name=pno]').length !== 1 ||
      row.find('input[name=pno]').attr('value') !== r.id) throw Error('Inconsistent permit status record');
  const place = /^([A-Z][A-Z .'-]*), CO (\d{5}(?:-\d{4})?)$/.exec(m[2]);
  if (!place || !supportedPlace(place[1], place[2].slice(0, 5))) throw Error('Missing or conflicting situs city or ZIP');
  if (!/^[1-9]\d*[A-Z]?$/.test(r.number) || !r.street) throw Error('Missing numbered permit situs');
  const street = clean(r.number + ' ' + r.street);
  const line = m[1].replace(/ (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+)$/, ' $1');
  if (line !== clean(street + ' ' + r.unit) && line !== clean(r.number + ' ' + r.unit + ' ' + r.street))
    throw Error('Conflicting permit street or unit');
  const site = siteOf({street, unit:r.unit, city:place[1], state:'CO', zip:place[2]});
  const notes = clean(row.find('td').eq(1).text());
  for (const u of notes.matchAll(/\b(?:APT|UNIT|STE|SUITE) +#?(\d+[A-Z]?)\b/g))
    if (u[1] !== site.unit_identifier) throw Error('Conflicting work unit');
  const inspections = [];
  const rows = table.find('tr').toArray();
  if (clean($(rows[2]).find('th').first().text()) !== 'DATE') throw Error('Missing inspection table');
  for (const tr of rows.slice(3)) {
    const cells = $(tr).find('td').toArray().map(x => clean($(x).text()));
    const [stamp, , kind, result] = cells;
    if (cells.length !== 6 || !/^\d{4}-\d\d-\d\d [0-2]\d:[0-5]\d:[0-5]\d$/.test(stamp) ||
        !day(stamp.slice(0, 10)) || stamp.slice(0, 10) < r.issued || !kind) throw Error('Invalid inspection row');
    // Administrative extensions do not constitute inspections.
    if (!/\bEXTEND RECORD\b/.test(kind)) inspections.push({stamp, kind, result});
  }
  return {site, status:m[7], inspections};
}

// Check the reported locality and ZIP together. Do not backfill from either.
function supportedPlace(city, zip) {
  const places = {
    PUEBLO: ['81001', '81003', '81004', '81005', '81006', '81007', '81008'],
    'PUEBLO WEST': ['81007'],
    'COLORADO CITY': ['81019'],
    RYE: ['81069'],
    BEULAH: ['81023'],
    AVONDALE: ['81022'],
    BOONE: ['81025'],
    FOWLER: ['81039'],
    FOUNTAIN: ['80817'],
  };
  return Object.hasOwn(places, city) && places[city].includes(zip);
}
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    COVE: 'Cv',
    ROAD: 'Rd',
    DRIVE: 'Dr',
    LANE: 'Ln',
    STREET: 'St',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'CO') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:CO |US )?(?:HWY|HIGHWAY|ROUTE|CR|COUNTY ROAD) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw Error('Missing, conflicting or unsupported address');
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city || null,
    state_code: state,
    country_code: 'US',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    route_number:
      /^(?:CO |US )?(?:HWY|HIGHWAY|ROUTE|CR|COUNTY ROAD) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  const line = clean(a.street).replace(/\.(?= |$)/g, '');
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit)
    throw Error('Conflicting site units');
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw Error('Ambiguous site unit');
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit || inline?.[1] || '',
      clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Pueblo',
  };
}

async function get(tools, request) {
  const reply = await tools.http.request(request);
  if (reply.status !== 200) throw Error('PRBD HTTP ' + reply.status);
  if (/captcha|sessionid|csrf|name=["']token|access_token/i.test(reply.text())) throw Error('Restricted response');
  return {reply, $:tools.cheerio.load(reply.text())};
}
export async function list({tools, from, to, params}) {
  if (Object.keys(params ?? {}).length || !day(from) || !day(to) || from > to)
    throw Error('Expected only inclusive issue dates since 1996');
  const {$} = await get(tools, report(from, to));
  return Array.from(readReport($, from, to).values(), r => ({request_identifier:r.id, issued:r.issued}));
}
export async function fetch({tools, input, params}) {
  const id = input?.request_identifier, issued = input?.issued;
  if (!valid(id) || !day(issued) || Object.keys(params ?? {}).length ||
      Object.keys(input).sort().join() !== 'issued,request_identifier')
    throw Error('Expected unchanged PRBD list row');
  const req = requests(id, issued);
  const daily = await get(tools, req.report);
  const r = readReport(daily.$, issued, issued).get(id);
  if (!r) throw Error('Permit absent from issue report');
  const permit = await get(tools, req.permit);
  verifyPermit(permit.$, r);
  const details = await get(tools, req.status);
  record(details.$, r);
  await tools.capture.save('report', daily.reply);
  await tools.capture.save('permit', permit.reply);
  await tools.capture.save('status', details.reply);
}
