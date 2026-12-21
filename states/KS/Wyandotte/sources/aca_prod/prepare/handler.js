const origin = 'https://aca-prod.accela.com';
const exportUrl = origin + '/UG/Export2CSV.ashx';
function iso(date) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date);
  if (!m) throw Error('Missing record date');
  const value = [m[3], m[1], m[2]].join('-');
  if (new Date(value).toISOString().slice(0, 10) !== value)
    throw Error('Invalid date');
  return value;
}
function parse(text) {
  const rows = [];
  let quoted = false,
    row = [],
    field = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(field.trim());
      field = '';
      if (c === '\n') {
        rows.push(row);
        row = [];
      }
    } else field += c;
  }
  if (quoted) throw Error('Truncated permit export');
  if (field.trim() || row.length) rows.push([...row, field.trim()]);
  const header = rows.shift();
  if (
    header?.join('|') !==
    'Date|Permit Number|Permit Type|Status|Address|Short Notes|'
  )
    throw Error('Unexpected Wyandotte export header');
  const seen = new Set();
  const records = rows.map((fields) => {
    const [date, number, type, status, address, notes] = fields;
    if (
      fields.length !== 7 ||
      fields[6] ||
      !number ||
      !type ||
      !status ||
      seen.has(number)
    )
      throw Error('Incomplete or duplicate Wyandotte permit row');
    seen.add(number);
    return { date: iso(date), number, type, status, address, notes };
  });
  if (!records.length || records.some((r) => r.date !== records[0].date))
    throw Error('Missing or inconsistent daily records');
  return records;
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|WITHHELD|CONFIDENTIAL|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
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
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PARKWAY: 'Pkwy',
    AVENUE: 'Ave',
    HIGHWAY: 'Hwy',
    PLACE: 'Pl',
    BOULEVARD: 'Blvd',
  })[s] || types.find((t) => t.toUpperCase() === s);
function address(number, pre, name, type, post, unit, city, zip, state = 'KS') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:KS |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
      /^(?:KS |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function site(raw) {
  const match = /^(.+), ([A-Z ]+),? KS (66\d{3}(?:-\d{4})?)$/.exec(clean(raw));
  if (
    !match ||
    match[2] !== 'KANSAS CITY' ||
    !/^(?:6610[1-69]|6611[12]|66012|66217)(?:-\d{4})?$/.test(match[3])
  )
    throw Error('Missing or conflicting Wyandotte situs locality');
  const unit = /(?: |, )(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/;
  const words = match[1].replace(unit, '').split(' '),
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
      unit.exec(match[1])?.[1] || '',
      match[2],
      match[3],
    ),
    county_name: 'Wyandotte',
  };
}

const numberPattern = /^[A-Z]+\d{2}-\d{4,6}$/;
const kinds = {
  'Private Demolition': 'Demolition',
  'Electrical Permit': 'Electrical',
  'Plumbing Permit': 'Plumbing',
  'Mechanical Permit': 'MechanicalHVAC',
  'Gas Permit': 'GasInstallation',
  Residential: 'GeneralBuilding',
  'New Single Family': 'ResidentialConstruction',
  'Residential Re Roof': 'Roofing',
  'Commercial Re Roof': 'Roofing',
  'Commercial New Non-Residential Building': 'CommercialConstruction',
  'Commercial Interior Remodel-Repair': 'GeneralBuilding',
  'Commercial Attached Addition-Enlarge Footprint': 'BuildingAddition',
  'Residential Attached Addition-Enlarge Footprint': 'BuildingAddition',
  'Residential Interior Remodel-Repair': 'GeneralBuilding',
  'Fire Suppression': 'FireProtectionSystem',
  'Grading-Excavation': 'SiteDevelopment',
};
function eligible(row) {
  return (
    numberPattern.test(row.number) &&
    Object.hasOwn(kinds, row.type) &&
    ['Issued', 'Inspections Completed', 'Finaled', 'Completed'].includes(
      row.status,
    )
  );
}
const url = origin + '/UG/Cap/CapHome.aspx?module=Building&TabName=Building';
const main = 'ctl00$PlaceHolderMain$';
const field = main + 'generalSearchForm$txtGS';
async function submit(tools, $, event, values = {}) {
  const form = {};
  $('input[name]').each((_, el) => {
    const item = $(el);
    if (!/^(button|submit|image|checkbox|radio)$/i.test(item.attr('type')))
      form[item.attr('name')] = item.val() || '';
  });
  $('select[name]').each((_, el) => {
    form[$(el).attr('name')] = $(el).val() || '';
  });
  if (!form.ACA_CS_FIELD || !form.__VIEWSTATE)
    throw Error('Wyandotte form unavailable');
  Object.assign(form, values, {
    __EVENTTARGET: main + event,
    __EVENTARGUMENT: '',
  });
  const res = await tools.http.request({
    url,
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      Referer: url,
      Origin: origin,
    },
    body: Object.entries(form)
      .map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v))
      .join('&'),
  });
  if (res.status !== 200) throw Error('Wyandotte form HTTP ' + res.status);
  return tools.cheerio.load(res.text());
}
async function search(tools, date, retryEmpty = true) {
  const home = await tools.http.get(url);
  if (home.status !== 200) throw Error('Wyandotte HTTP ' + home.status);
  const day = date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(0, 4);
  const $ = await submit(
    tools,
    tools.cheerio.load(home.text()),
    'btnNewSearch',
    {
      [field + 'StartDate']: day,
      [field + 'EndDate']: day,
      [field + 'PermitNumber']: '',
    },
  );
  const table = $('body').text().replace(/\s+/g, ' ');
  if (
    table.includes(
      'Your search returned no results. Please modify your search criteria',
    )
  ) {
    // Accela can intermittently report no matches for a populated day.
    // Confirm once, then disclose the missing export to list callers.
    if (retryEmpty) return search(tools, date, false);
    return { rows: [] };
  }
  const count =
    table.match(/(\d+) Record results matching your search results/i) ||
    table.match(/Showing 1-\d+ of (\d+)/);
  if (!count || !$('[id$="top4btnExport"]').length)
    throw Error('No confirmed Wyandotte daily export');
  // Keep transient WebForms state out of evidence. The public download is the complete search response.
  await submit(
    tools,
    $,
    'dgvPermitList$gdvPermitList$gdvPermitListtop4btnExport',
  );
  const now = new Date();
  const res = await tools.http.request({
    url: exportUrl + '?flag=' + now.getSeconds() + now.getMinutes(),
    headers: { Referer: url },
  });
  if (res.status !== 200 || res.type !== 'text/csv')
    throw Error('Permit CSV unavailable');
  const rows = parse(res.text());
  if (rows.length !== Number(count[1]) || rows.some((r) => r.date !== date))
    throw Error('Wrong date or truncated Wyandotte results');
  return { rows, res };
}
function valid(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  );
}
export async function list({ from, to, params, tools }) {
  if (
    Object.keys(params || {}).length ||
    !valid(from) ||
    !valid(to) ||
    from > to
  )
    throw Error('Supply only inclusive record dates');
  const rows = [];
  const gaps = [];
  let total = 0;
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const date = new Date(t).toISOString().slice(0, 10);
    const result = await search(tools, date);
    if (!result.res)
      gaps.push(
        date + ' returned no records twice. No export to confirm count.',
      );
    total += result.rows.length;
    for (const r of result.rows.filter(eligible))
      rows.push({
        request_identifier: r.number,
        record_date: r.date,
        permit_type: r.type,
        status: r.status,
        address: r.address,
        notes: r.notes,
      });
  }
  return { rows, portal_total: total, listed_count: rows.length, gaps };
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Object.keys(params || {}).length ||
    Object.keys(input).sort().join() !==
      'address,notes,permit_type,record_date,request_identifier,status' ||
    typeof input.request_identifier !== 'string' ||
    !numberPattern.test(input.request_identifier) ||
    !valid(input.record_date)
  )
    throw Error('Expected an unchanged Wyandotte permit row');
  const { rows, res } = await search(tools, input.record_date);
  const row = rows.find((r) => r.number === input.request_identifier);
  if (
    !row ||
    !eligible(row) ||
    row.type !== input.permit_type ||
    row.status !== input.status ||
    row.address !== input.address ||
    row.notes !== input.notes
  )
    throw Error('Missing or changed Wyandotte permit');
  site(row.address);
  await tools.capture.save('permits', res);
}
