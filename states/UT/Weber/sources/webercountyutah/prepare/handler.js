// Report sections from webercountyutah.gov for a single parcel.
const reports = {
  c: (() => {
// Weber County Parcel Search. The Property cell is distinct from Owner and Mailing.
// Capture the two linked tabs of one public parcel. Do not request other services.
const base = 'https://webercountyutah.gov/parcelsearch/';
const pages = ['ownership-info', 'property-characteristics'];
const valid = (id) => typeof id === 'string' && /^(?!000000000)\d{9}$/.test(id);
const request = (name, id) => ({
  url: base + name + '.php',
  method: 'GET',
  multiValueQueryString: { id: [id] },
});
function publicPage(body, id) {
  const html = body.replace(/<!--[\s\S]*?-->/g, '');
  const ids = Array.from(
    html.matchAll(/Parcel\s*#:\s*<strong>\s*([^<]*?)\s*<\/strong>/gi),
    (m) => m[1],
  );
  // The public template includes an inactive privacy notice. Require it to be hidden.
  const visible = html.replace(
    /<div class="row" style="display:none">\s*<div class=" col-md-12">\s*<div class="text-center">\s*<strong>\s*Sorry, but this is a private parcel and therefore the information on this page is private\. Thank you\.\s*<\/strong>/g,
    '',
  );
  if (
    !valid(id) ||
    ids.length !== 2 ||
    ids.some((p) => p !== id) ||
    !/Weber County Parcel Search/.test(html) ||
    !/<\/html>/i.test(html) ||
    /private parcel|confidential|restricted|access denied|captcha|undergoing maintenance|sessionid|verificationtoken|csrf/i.test(
      visible,
    )
  )
    throw Error('Missing, private or conflicting Weber parcel');
  // Only the navigation tabs identify the current record. The Prior Parcel
  // Numbers section may link to unrelated, discontinued parcels.
  const tabs = html.split('<h3>Parcel #:')[0];
  for (const [, pin] of tabs.matchAll(
    /(?:current-taxes|ownership-info|tax-history|property-characteristics)\.php\?id=([^"'&\s]+)/g,
  ))
    if (pin !== id) throw Error('Conflicting linked parcel');
  return html;
}
function text(s) {
  return s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}
function cell(html, label) {
  const rx = new RegExp(
    '<strong[^>]*>\\s*' +
      label +
      '\\s*</strong>\\s*</div>\\s*<div class="col-md-8">([\\s\\S]*?)</div>',
    'gi',
  );
  const values = Array.from(html.matchAll(rx), (m) => m[1]);
  if (values.length !== 1) throw Error('Missing or conflicting ' + label);
  return values[0];
}
function situs(html, id) {
  if (!html.split('<h3>Parcel #:')[0].includes(pages[1] + '.php?id=' + id))
    throw Error('Missing same-parcel link');
  const lines = cell(html, 'Property')
    .split(/<br\s*\/?\s*>/i)
    .map(text)
    .filter(Boolean);
  if (lines.length !== 2) throw Error('Missing or ambiguous property street');
  const match = /^([A-Z][A-Z '-]*?)(?: (\d{5})(?:-?(\d{4}))?)?$/.exec(
    clean(lines[1]),
  );
  if (!match || (match[2] && !places[match[1]]?.includes(match[2])))
    throw Error('Invalid property locality');
  return siteOf({
    street: lines[0],
    city: match[1],
    zip: match[2] ? match[2] + (match[3] ? '-' + match[3] : '') : null,
  });
}
const places = {
  OGDEN: ['84401', '84403', '84404', '84405', '84414'],
  ROY: ['84067'],
  'WEST HAVEN': ['84401', '84404', '84315'],
  'NORTH OGDEN': ['84414', '84404'],
  EDEN: ['84310'],
  'SOUTH OGDEN': ['84403', '84405'],
  HOOPER: ['84315'],
  'PLAIN CITY': ['84404'],
  HUNTSVILLE: ['84317'],
  'WASHINGTON TERRACE': ['84405'],
  'PLEASANT VIEW': ['84414', '84404'],
  'FARR WEST': ['84404'],
  RIVERDALE: ['84405'],
  HARRISVILLE: ['84404', '84414'],
  'MARRIOTT SLATERVILLE': ['84404'],
  'MARRIOTT-SLATERVILLE': ['84404'],
  LIBERTY: ['84310'],
  UINTAH: ['84405', '84403'],
  TAYLOR: ['84401'],
  'WEST WEBER': ['84401'],
  'OGDEN VALLEY': ['84310', '84317'],
  WARREN: ['84404'],
  'WEST WARREN': ['84404'],
  REESE: ['84404'],
  'OGDEN VALLEY CITY': ['84310', '84317'],
};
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
  if (
    typeof a.street !== 'string' ||
    typeof a.city !== 'string' ||
    !Object.hasOwn(places, clean(a.city))
  )
    throw Error('Unsupported Weber situs');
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
    county_name: 'Weber',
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
    throw Error('Only a nine-digit Weber parcel_id string is accepted');
  for (const page of pages) {
    const r = await tools.http.request(request(page, id));
    if (r.status !== 200 || r.type !== 'text/html')
      throw Error('Weber parcel HTTP ' + r.status + ' ' + r.type);
    const html = publicPage(r.text(), id);
    if (page === pages[0]) situs(html, id);
    await tools.capture.save(page, r);
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })(),
  t: (() => {
// Weber County Parcel Search. The Property cell is distinct from Owner and Mailing.
// Capture the two linked tabs of one public parcel. Do not request other services.
const base = 'https://webercountyutah.gov/parcelsearch/';
const pages = ['ownership-info', 'tax-history'];
const valid = (id) => typeof id === 'string' && /^(?!000000000)\d{9}$/.test(id);
const request = (name, id) => ({
  url: base + name + '.php',
  method: 'GET',
  multiValueQueryString: { id: [id] },
});
function publicPage(body, id) {
  const html = body.replace(/<!--[\s\S]*?-->/g, '');
  const ids = Array.from(
    html.matchAll(/Parcel\s*#:\s*<strong>\s*([^<]*?)\s*<\/strong>/gi),
    (m) => m[1],
  );
  // The public template includes an inactive privacy notice. Require it to be hidden.
  const visible = html.replace(
    /<div class="row" style="display:none">\s*<div class=" col-md-12">\s*<div class="text-center">\s*<strong>\s*Sorry, but this is a private parcel and therefore the information on this page is private\. Thank you\.\s*<\/strong>/g,
    '',
  );
  if (
    !valid(id) ||
    ids.length !== 2 ||
    ids.some((p) => p !== id) ||
    !/Weber County Parcel Search/.test(html) ||
    !/<\/html>/i.test(html) ||
    /private parcel|confidential|restricted|access denied|captcha|undergoing maintenance|sessionid|verificationtoken|csrf/i.test(
      visible,
    )
  )
    throw Error('Missing, private or conflicting Weber parcel');
  // Only the navigation tabs identify the current record. The Prior Parcel
  // Numbers section may link to unrelated, discontinued parcels.
  const tabs = html.split('<h3>Parcel #:')[0];
  for (const [, pin] of tabs.matchAll(
    /(?:current-taxes|ownership-info|tax-history|property-characteristics)\.php\?id=([^"'&\s]+)/g,
  ))
    if (pin !== id) throw Error('Conflicting linked parcel');
  return html;
}
function text(s) {
  return s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}
function cell(html, label) {
  const rx = new RegExp(
    '<strong[^>]*>\\s*' +
      label +
      '\\s*</strong>\\s*</div>\\s*<div class="col-md-8">([\\s\\S]*?)</div>',
    'gi',
  );
  const values = Array.from(html.matchAll(rx), (m) => m[1]);
  if (values.length !== 1) throw Error('Missing or conflicting ' + label);
  return values[0];
}
function situs(html, id) {
  if (!html.split('<h3>Parcel #:')[0].includes(pages[1] + '.php?id=' + id))
    throw Error('Missing same-parcel link');
  const lines = cell(html, 'Property')
    .split(/<br\s*\/?\s*>/i)
    .map(text)
    .filter(Boolean);
  if (lines.length !== 2) throw Error('Missing or ambiguous property street');
  const match = /^([A-Z][A-Z '-]*?)(?: (\d{5})(?:-?(\d{4}))?)?$/.exec(
    clean(lines[1]),
  );
  if (!match || (match[2] && !places[match[1]]?.includes(match[2])))
    throw Error('Invalid property locality');
  return siteOf({
    street: lines[0],
    city: match[1],
    zip: match[2] ? match[2] + (match[3] ? '-' + match[3] : '') : null,
  });
}
const places = {
  OGDEN: ['84401', '84403', '84404', '84405', '84414'],
  ROY: ['84067'],
  'WEST HAVEN': ['84401', '84404', '84315'],
  'NORTH OGDEN': ['84414', '84404'],
  EDEN: ['84310'],
  'SOUTH OGDEN': ['84403', '84405'],
  HOOPER: ['84315'],
  'PLAIN CITY': ['84404'],
  HUNTSVILLE: ['84317'],
  'WASHINGTON TERRACE': ['84405'],
  'PLEASANT VIEW': ['84414', '84404'],
  'FARR WEST': ['84404'],
  RIVERDALE: ['84405'],
  HARRISVILLE: ['84404', '84414'],
  'MARRIOTT SLATERVILLE': ['84404'],
  'MARRIOTT-SLATERVILLE': ['84404'],
  LIBERTY: ['84310'],
  UINTAH: ['84405', '84403'],
  TAYLOR: ['84401'],
  'WEST WEBER': ['84401'],
  'OGDEN VALLEY': ['84310', '84317'],
  WARREN: ['84404'],
  'WEST WARREN': ['84404'],
  REESE: ['84404'],
  'OGDEN VALLEY CITY': ['84310', '84317'],
};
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
  if (
    typeof a.street !== 'string' ||
    typeof a.city !== 'string' ||
    !Object.hasOwn(places, clean(a.city))
  )
    throw Error('Unsupported Weber situs');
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
    county_name: 'Weber',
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
    throw Error('Only a nine-digit Weber parcel_id string is accepted');
  for (const page of pages) {
    const r = await tools.http.request(request(page, id));
    if (r.status !== 200 || r.type !== 'text/html')
      throw Error('Weber parcel HTTP ' + r.status + ' ' + r.type);
    const html = publicPage(r.text(), id);
    if (page === pages[0]) situs(html, id);
    await tools.capture.save(page, r);
  }
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
    return fetch
  })()
}

// A single portal lookup per selector. Identical read requests share a response
// only within this fetch. Include the full query, headers and body in the key.
export async function fetch(context) {
  const cache = new Map()
  const evidence = []
  const http = {}
  for (const method of ['get', 'request']) {
    http[method] = async (...args) => {
      const key = JSON.stringify([method, args])
      if (!cache.has(key)) cache.set(key, context.tools.http[method](...args))
      return cache.get(key)
    }
  }
  for (const [section, read] of Object.entries(reports)) {
    const names = new Set()
    const capture = {
      async save(name, response) {
        if (names.has(name)) throw Error('DUPLICATE_CAPTURE')
        names.add(name)
        const existing = evidence.find(e => e.response === response && e.name === name)
        if (existing) existing.sections += section
        else evidence.push({ sections: section, name, response })
      }
    }
    await read({ ...context, tools: { ...context.tools, http, capture } })
    if (!names.size) throw Error('EMPTY_REPORT')
  }
  for (const { sections, name, response } of evidence) {
    await context.tools.capture.save(sections + '-' + name, response)
  }
}
