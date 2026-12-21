// Salt Lake County Assessor Parcel Viewer. Each tab is requested directly by parcel.
const root = 'https://apps.saltlakecounty.gov/assessor/new/javaapi2/';
const valid = (id) => typeof id === 'string' && /^(?!0{14})\d{14}$/.test(id);
const text = (s) =>
  s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
function rows(html) {
  if (
    !html ||
    !/<\/table>/i.test(html) ||
    /<script|captcha|login required|access denied/i.test(html)
  )
    throw Error('Missing or restricted record');
  return Array.from(html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr[^>]*>/gi), (r) =>
    r[1]
      .split(/<td\b[^>]*>/i)
      .slice(1)
      .map(text),
  ).filter((row) => row.some(Boolean));
}
function fields(table) {
  const result = {};
  for (const row of table) {
    if (row.length === 1) continue;
    const [key, value] = row;
    if (row.length !== 2 || !key || Object.hasOwn(result, key))
      throw Error('Ambiguous assessor field ' + key);
    result[key] = value;
  }
  return result;
}
function amount(v) {
  if (!/^\$?\s*(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(v))
    throw Error('Invalid valuation');
  const n = Number(v.replace(/[$, ]/g, ''));
  if (!Number.isSafeInteger(n)) throw Error('Unsafe amount');
  return n;
}
function valuation(year, land, building, total, rate) {
  if (!/^20\d\d$/.test(year) || (rate && !/^0?\.\d+$/.test(rate)))
    throw Error('Invalid assessment year or rate');
  const a = amount(land),
    b = amount(building),
    c = amount(total);
  if (a + b !== c) throw Error('Conflicting valuation');
  const value = {
    tax_year: Number(year),
    property_land_amount: a,
    property_building_amount: b,
    property_market_value_amount: c,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  };
  if (rate) value.millage_rate = Number(rate) * 1000;
  return value;
}
function parcel(html, id) {
  const t = rows(html),
    p = fields(t);
  const years = t.filter((r) => /^Valuation \/ Tax Year /.test(r[0]));
  if (
    !valid(id) ||
    p['Parcel Record'] !== id ||
    !p.Address ||
    years.length !== 1
  )
    throw Error('Missing or conflicting parcel');
  const site = siteOf({ street: p.Address });
  const year = years[0][0].split(' ').at(-1);
  const now = valuation(
    year,
    p['Land Value'],
    p['Building Value'],
    p['Final Value:'],
  );
  const legal = text(html).split('Legal Description:');
  if (legal.length !== 2) throw Error('Missing legal field');
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal[1].trim() || null,
  };
  if (p['Municipal Zone'] && !invalid.test(clean(p['Municipal Zone'])))
    property.zoning = p['Municipal Zone'];
  return { property, site, now, acres: Number(p['Total Acreage']) };
}
function history(html, now) {
  const [title, header, ...rest] = rows(html);
  if (
    title?.[0] !== 'Value History / Tax Year ' + now.tax_year ||
    header?.join('|') !== '|Rec ID|Land $|Building $|Final $|Tax Rate' ||
    !rest.length
  )
    throw Error('Unexpected history');
  return rest.map((r, i) => {
    if (r.length !== 6 || r[1] !== '1' || Number(r[0]) !== now.tax_year - i - 1)
      throw Error('Conflicting history');
    return valuation(r[0], ...r.slice(2));
  });
}
function residence(html, id) {
  const p = fields(
    rows(html.slice(html.lastIndexOf('<tr', html.indexOf('Residence Record')))),
  );
  if (
    p['Residence Record'] !== '1' ||
    !html.includes('sketch2.cfm?parcel=' + id + '&') ||
    Array.from(html.matchAll(/\?parcel=(\d+)/gi)).some((m) => m[1] !== id)
  )
    throw Error('Missing or conflicting residence');
  return p;
}
function land(html, acres) {
  const tables = Array.from(html.matchAll(/<table\b[\s\S]*?<\/table>/gi), (m) =>
    Array.from(m[0].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), (c) =>
      text(c[1]),
    ),
  );
  if (
    tables.length !== 2 ||
    tables[0][0] !== 'Land Record' ||
    tables[1][1] !== '1'
  )
    throw Error('Missing or multiple land records');
  const data = Object.fromEntries(tables[0].map((k, i) => [k, tables[1][i]]));
  if (
    data['Lot Use'] !== 'RESIDENTIAL' ||
    !acres ||
    Number(data.Acres) !== acres
  )
    throw Error('Conflicting or nonresidential lot');
  return data;
}

const tabs = ['parcel', 'value_history', 'residence2', 'land_record'];
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    WAY: 'Way',
    TERRACE: 'Ter',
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
function address(number, pre, name, type, post, unit, city, zip, state = 'UT') {
  const grid = /^[1-9]\d{0,4}$/.test(name) && /^[NSEW]$/.test(post) && !type;
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    (!/[A-Z]/.test(name) && !grid) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:BOX|AND|P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /\b(?:RD|ST|LN|DR|AVE|CT|ROAD|LANE|DRIVE|STREET) \d/.test(name) ||
    (type && !suffix(type)) ||
    (!type &&
      !grid &&
      !/^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
      /^(?:UT |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  if (typeof a.street !== 'string') throw Error('Missing situs');
  if (/[,;&/]|[\r\n]/.test(a.street))
    throw Error('Multiple or ambiguous streets');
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
    direction.test(words.at(-1)) && words.length >= 2 ? words.pop() : '';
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
    county_name: 'Salt Lake',
  };
}

async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  if (
    !valid(id) ||
    Array.isArray(input) ||
    Object.keys(input).join() !== 'parcel_id' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a Salt Lake parcel_id string is accepted');
  let main;
  for (const name of tabs) {
    const r = await tools.http.request({
      method: 'GET',
      url: root + name + '.cfm',
      multiValueQueryString: { parcel: [id] },
    });
    if (r.status !== 200) throw Error('Assessor HTTP ' + r.status);
    const html = r.text();
    if (name === 'parcel') main = parcel(html, id);
    if (name === 'value_history') history(html, main.now);
    if (name === 'residence2') residence(html, id);
    if (name === 'land_record') land(html, main.acres);
    await tools.capture.save(name.replace('_', '-'), r);
  }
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
