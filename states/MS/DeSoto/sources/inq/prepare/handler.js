// Report sections from inq.dsmgov.com for a single parcel.
const reports = {
  c: (() => {
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const pin = (value) =>
  typeof value === 'string' && /^[1-9]\d{8}[A-Z0-9 ]{6}\d{7}$/.test(value);
function check(ok, why) {
  if (!ok) throw Error(why);
}
function site(raw, town = '') {
  const line = clean(raw).toUpperCase();
  const city = clean(town).toUpperCase();
  const bad =
    /\b(?:UNASSIGNED|UNNAMED|UNADDRESSED|UNKNOWN|UNAVAILABLE|NONE|NULL|TBD|UNDEFINED|NOT ASSIGNED|NOT AVAILABLE|NO NAME|NO ADDRESS|NO STREET|MULTIPLE|VARIOUS|PENDING|VACANT|TEST|PO BOX|P O BOX|N A|NA|UNK|REDACTED|X+)\b/;
  check(
    !bad.test((line + ' ' + city).replaceAll('.', '')) &&
      (!city || /^[A-Z][A-Z '-]+$/.test(city)),
    'Invalid situs',
  );
  const marker = / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const unit = line.match(marker)?.[1] || null;
  const parts = line.replace(marker, '').split(' ');
  const number = parts.shift();
  const direction = (x) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[x] ||
    (/^(?:N|S|E|W|NE|SE|NW|SW)$/.test(x) ? x : null);
  const post = parts.length > 1 ? direction(parts.at(-1)) : null;
  if (post) parts.pop();
  const types =
    'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Pass Pkwy Pl Pt Rd Rdg Run St Ter Trce Trl Way Xing'.split(
      ' ',
    );
  const last = parts.at(-1);
  const suffix =
    parts.length > 1 &&
    (types.find((t) => t.toUpperCase() === last) ||
      {
        ROAD: 'Rd',
        DRIVE: 'Dr',
        LANE: 'Ln',
        COVE: 'Cv',
        STREET: 'St',
        COURT: 'Ct',
        CIRCLE: 'Cir',
        AVENUE: 'Ave',
      }[last]);
  if (suffix) parts.pop();
  const pre = parts.length > 1 ? direction(parts[0]) : null;
  if (pre) parts.shift();
  // A possessive ending in 'S otherwise looks like a cardinal in the normalized schema.
  const name = parts.join(' ').replace(/([A-Z])'S\b/g, '$1S');
  check(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^9{5}/.test(number) &&
      /^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:LOT|UNIT|APT|STE|SUITE|BLDG|TRLR|BOX|PARCEL|N|S|E|W|NW|NE|SW|SE)\b/.test(
        name,
      ) &&
      !/^(?:0+|UNIT|APT|SUITE|STE)$/.test(unit) &&
      (!/ \d+[A-Z]?$/.test(name) ||
        /^(?:US |MS )?(?:HIGHWAY|HWY|ROUTE) \d+[A-Z]?$/.test(name)),
    'Missing or ambiguous property street/unit',
  );
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    city_name: city || null,
    county_name: 'DeSoto',
    state_code: 'MS',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number:
      /^(?:US |MS )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}
// DeSoto public Real Property Appraisal. LRLOC* are the displayed property
// address. LRMADD and LINCOF are owner contact fields, never situs.
const url = 'https://inq.dsmgov.com/prontotax';
const selector = (q) => q?.parcel_number?.[0];
const text = (x) => clean(String(x ?? '').replace(/<\/?br\s*\/?>/gi, ' '));
async function read(id, get) {
  const client = { client_id: '11885', system: 'applications' };
  const app = { ...client, pgm: 'RealPropertyAppraisal', parcel_number: id };
  const root = await get('record', { ...app, action: 'getRec' });
  const a = root.data;
  check(
    root.success === true && a?.RECTYPE === 'R' && a.LRSTID === id,
    'Missing or conflicting appraisal',
  );
  check(
    typeof a.LRLOCN === 'string' &&
      /^\d+[A-Z]?$/.test(a.LRLOCN.trim()) &&
      typeof a.LRLOCS === 'string' &&
      typeof a.LRLOCC === 'string',
    'Incomplete situs fields',
  );
  const address = site(a.LRLOCN + ' ' + a.LRLOCS, a.LRLOCC);
  const legal = text(a.LRDESC);
  const lot = legal.match(/\bLOT (\d+[A-Z]?)$/i)?.[1] || null;
  const location = {
    section: clean(a.LRSECT) || null,
    township: clean(a.LRTWN) || null,
    range: clean(a.LRRNGE) || null,
    lot,
    block: null,
  };
  const uses = [a.LRUSE1, a.LRUSE2].filter((x) => x && x !== '0 -');
  const single =
    uses.length &&
    uses.every((x) =>
      /^111[01] - ONE FAMILY UNIT(?:-OWNER OCCUPIED)?$/.test(x),
    );
  const property = {
    parcel_identifier: id,
    property_type: single ? 'SingleFamily' : 'LandParcel',
    property_legal_description_text: legal || null,
    subdivision: clean(a.SBNAME) || null,
  };
  if (single)
    Object.assign(property, {
      number_of_units: 1,
      property_usage_type: 'Residential',
    });
  const out = { property, address, location, sources: ['record'] };
  const history = await get('deeds', { ...app, action: 'getDeeds' });
  check(
    history.success === true &&
      Array.isArray(history.recs) &&
      history.totalCount === history.recs.length,
    'Incomplete deed history',
  );
  // The deed grid omits the PIN. Require its references to agree with
  // the deed slots on this PIN's own appraisal before accepting it.
  const refs = [];
  for (let i = 1; i <= 6; i++) {
    const date = a[i === 1 ? 'LRDDDT' : 'LRDDT' + i],
      book = clean(a[i === 1 ? 'LRDDBK' : 'LRDBK' + i]),
      page = clean(a[i === 1 ? 'LRDDPG' : 'LRDPG' + i]);
    if (date === '0' && !book && !page) continue;
    check(
      /^\d{8}$/.test(date) &&
        date > '19000101' &&
        date < '21000101' &&
        book &&
        page,
      'Incomplete deed slot',
    );
    refs.push([date, book, page].join('/'));
  }
  out.deeds = history.recs.map((d) => {
    const date = d.DHDDDT,
      book = clean(d.DHDDBK),
      page = clean(d.DHDDPG);
    check(
      /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        new Date(date).toISOString().slice(0, 10) === date &&
        !clean(d.LRDLT) &&
        (!d.LRSTID || d.LRSTID === id),
      'Invalid deed entry',
    );
    const i = refs.indexOf([date.replaceAll('-', ''), book, page].join('/'));
    check(i >= 0, 'Deed inconsistent with parcel');
    refs.splice(i, 1);
    return { date, book, page };
  });
  check(!refs.length, 'Missing deed history');
  const buildings = await get('buildings', { ...app, action: 'getBuildings' });
  const land = await get('land', { ...app, action: 'getLand' });
  for (const [j, k] of [
    [buildings, 'ILKEY'],
    [land, 'LRSTID'],
  ]) {
    check(
      j.success === true &&
        Array.isArray(j.recs) &&
        j.recs.length === j.totalCount &&
        j.recs.every((r) => r[k] === id),
      'Incomplete or conflicting appraisal details',
    );
  }
  check(
    new Set(buildings.recs.map((r) => r['IIMP#'])).size ===
      buildings.totalCount,
    'Duplicate improvement',
  );
  const homes = buildings.recs.filter(
    (b) => b.ITYPE === 'RES' && b.IBTYP === 'RESIDENTIAL',
  );
  if (homes.length === 1 && /^[12]\d{3}$/.test(homes[0].IYRBLT)) {
    property.property_structure_built_year = Number(homes[0].IYRBLT);
    if (Number(homes[0].IAPVAL) > 0) property.build_status = 'Improved';
    out.sources.push('buildings');
  }
  if (homes.length === 1) {
    if (!out.sources.includes('buildings')) out.sources.push('buildings');
    property.property_usage_type = 'Residential';
    if (/^SINGLE FAMILY\b/.test(homes[0].IDESC))
      property.property_type = 'SingleFamily';
    if (!single && property.property_type === 'LandParcel')
      property.property_type = 'Building';
  }
  check(
    homes.length <= 1,
    'Multiple residential structures cannot share one structure link',
  );
  out.homes = homes;
  const areas = land.recs.map((r) => Number(r.UNCULT) + Number(r.CULT));
  if (areas.length && areas.every((n) => Number.isFinite(n) && n > 0)) {
    out.acres = Number(areas.reduce((a, b) => a + b, 0).toFixed(6));
    out.landSource = 'land';
  }
  return out;
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  check(
    pin(id) &&
      Object.keys(input).join() === 'parcel_id' &&
      !Object.keys(params || {}).length,
    'Supply only the exact DeSoto parcel_id with its internal padding',
  );
  await read(id, async (name, fields) => {
    const reply = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: Object.fromEntries(
        Object.entries(fields).map(([k, v]) => [k, [String(v)]]),
      ),
    });
    check(reply.status === 200, 'Public record HTTP ' + reply.status);
    const result = reply.json();
    await tools.capture.save(name, reply);
    return result;
  });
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
const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const pin = (value) =>
  typeof value === 'string' && /^[1-9]\d{8}[A-Z0-9 ]{6}\d{7}$/.test(value);
function check(ok, why) {
  if (!ok) throw Error(why);
}
function site(raw, town = '') {
  const line = clean(raw).toUpperCase();
  const city = clean(town).toUpperCase();
  const bad =
    /\b(?:UNASSIGNED|UNNAMED|UNADDRESSED|UNKNOWN|UNAVAILABLE|NONE|NULL|TBD|UNDEFINED|NOT ASSIGNED|NOT AVAILABLE|NO NAME|NO ADDRESS|NO STREET|MULTIPLE|VARIOUS|PENDING|VACANT|TEST|PO BOX|P O BOX|N A|NA|UNK|REDACTED|X+)\b/;
  check(
    !bad.test((line + ' ' + city).replaceAll('.', '')) &&
      (!city || /^[A-Z][A-Z '-]+$/.test(city)),
    'Invalid situs',
  );
  const marker = / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const unit = line.match(marker)?.[1] || null;
  const parts = line.replace(marker, '').split(' ');
  const number = parts.shift();
  const direction = (x) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[x] ||
    (/^(?:N|S|E|W|NE|SE|NW|SW)$/.test(x) ? x : null);
  const post = parts.length > 1 ? direction(parts.at(-1)) : null;
  if (post) parts.pop();
  const types =
    'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Pass Pkwy Pl Pt Rd Rdg Run St Ter Trce Trl Way Xing'.split(
      ' ',
    );
  const last = parts.at(-1);
  const suffix =
    parts.length > 1 &&
    (types.find((t) => t.toUpperCase() === last) ||
      {
        ROAD: 'Rd',
        DRIVE: 'Dr',
        LANE: 'Ln',
        COVE: 'Cv',
        STREET: 'St',
        COURT: 'Ct',
        CIRCLE: 'Cir',
        AVENUE: 'Ave',
      }[last]);
  if (suffix) parts.pop();
  const pre = parts.length > 1 ? direction(parts[0]) : null;
  if (pre) parts.shift();
  // A possessive ending in 'S otherwise looks like a cardinal in the normalized schema.
  const name = parts.join(' ').replace(/([A-Z])'S\b/g, '$1S');
  check(
    /^[1-9]\d{0,5}[A-Z]?$/.test(number) &&
      !/^9{5}/.test(number) &&
      /^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:LOT|UNIT|APT|STE|SUITE|BLDG|TRLR|BOX|PARCEL|N|S|E|W|NW|NE|SW|SE)\b/.test(
        name,
      ) &&
      !/^(?:0+|UNIT|APT|SUITE|STE)$/.test(unit) &&
      (!/ \d+[A-Z]?$/.test(name) ||
        /^(?:US |MS )?(?:HIGHWAY|HWY|ROUTE) \d+[A-Z]?$/.test(name)),
    'Missing or ambiguous property street/unit',
  );
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    city_name: city || null,
    county_name: 'DeSoto',
    state_code: 'MS',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number:
      /^(?:US |MS )?(?:HIGHWAY|HWY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}
// DeSoto public Real Property Appraisal. LRLOC* are the displayed property
// address. LRMADD and LINCOF are owner contact fields, never situs.
const url = 'https://inq.dsmgov.com/prontotax';
const selector = (q) => q?.parcel_number?.[0];
const text = (x) => clean(String(x ?? '').replace(/<\/?br\s*\/?>/gi, ' '));
async function read(id, get) {
  const client = { client_id: '11885', system: 'applications' };
  const app = { ...client, pgm: 'RealPropertyAppraisal', parcel_number: id };
  const root = await get('record', { ...app, action: 'getRec' });
  const a = root.data;
  check(
    root.success === true && a?.RECTYPE === 'R' && a.LRSTID === id,
    'Missing or conflicting appraisal',
  );
  check(
    typeof a.LRLOCN === 'string' &&
      /^\d+[A-Z]?$/.test(a.LRLOCN.trim()) &&
      typeof a.LRLOCS === 'string' &&
      typeof a.LRLOCC === 'string',
    'Incomplete situs fields',
  );
  const address = site(a.LRLOCN + ' ' + a.LRLOCS, a.LRLOCC);
  const legal = text(a.LRDESC);
  const lot = legal.match(/\bLOT (\d+[A-Z]?)$/i)?.[1] || null;
  const location = {
    section: clean(a.LRSECT) || null,
    township: clean(a.LRTWN) || null,
    range: clean(a.LRRNGE) || null,
    lot,
    block: null,
  };
  const uses = [a.LRUSE1, a.LRUSE2].filter((x) => x && x !== '0 -');
  const single =
    uses.length &&
    uses.every((x) =>
      /^111[01] - ONE FAMILY UNIT(?:-OWNER OCCUPIED)?$/.test(x),
    );
  const property = {
    parcel_identifier: id,
    property_type: single ? 'SingleFamily' : 'LandParcel',
    property_legal_description_text: legal || null,
    subdivision: clean(a.SBNAME) || null,
  };
  if (single)
    Object.assign(property, {
      number_of_units: 1,
      property_usage_type: 'Residential',
    });
  const out = { property, address, location, sources: ['record'] };
  // Follow the same parcel's View Current Tax Bill and Prior Year controls.
  const receipt = root.currentRpCollectionReceipt;
  check(
    root.hasRpCollections === true && /^R:\d{4}:\d+:\d+$/.test(receipt),
    'Missing current receipt',
  );
  const [record_type, tax_year, receipt_number, sub_number] =
    receipt.split(':');
  const bill = { ...client, pgm: 'CombinedCollection' };
  out.taxes = [];
  let previous = null;
  for (let i = 0; i < 100; i++) {
    const query =
      i === 0
        ? {
            action: 'getRec',
            record_type,
            tax_year,
            receipt_number,
            sub_number,
          }
        : { action: 'getPrior', parcel_number: id, tax_year: previous };
    const key = 'bill' + i;
    const doc = await get(key, { ...bill, ...query });
    if (
      i > 0 &&
      doc.success === false &&
      doc.message === 'No record found.' &&
      !doc.data
    )
      return out;
    const b = doc.data;
    // Prior Year also traverses land redemption entries. Their PADDR
    // belongs to the payee. Keep the evidence but never treat it as a roll.
    if (
      i &&
      doc.success === true &&
      b?.RECTYPE === 'L' &&
      b.PARCEL === id &&
      Number.isInteger(b.YEAR) &&
      b.YEAR >= 1900 &&
      b.YEAR < previous
    ) {
      previous = b.YEAR;
      continue;
    }
    check(
      doc.success === true &&
        b?.RECTYPE === 'R' &&
        b.PARCEL === id &&
        (!doc.assessmentParcelNumber || doc.assessmentParcelNumber === id) &&
        Number.isInteger(b.YEAR) &&
        b.YEAR >= 1900 &&
        (i === 0
          ? ['R', b.YEAR, b.REC, b.SUB].join(':') === receipt
          : b.YEAR < previous),
      'Conflicting bill or year',
    );
    const [street, town, ...extra] = String(b.PADDR).split(',').map(clean);
    // Older bills truncate the city to fit PADDR. Never accept a truncated street.
    check(
      !extra.length &&
        street === clean(a.LRLOCN + ' ' + a.LRLOCS) &&
        (town === undefined ||
          (town.length >= 3 &&
            clean(a.LRLOCC).startsWith(town) &&
            (town === clean(a.LRLOCC) || b.PADDR.length >= 29))),
      'Tax situs mismatch ' + b.YEAR,
    );
    check(
      [
        b.RAPIMV,
        b.RAPCUV,
        b.RAPUNV,
        b.RTOTAP,
        b.RTOTAS,
        b.RMLRT,
        b.RNETTX,
        b.HSVAL,
      ].every((v) => Number.isFinite(v) && v >= 0) &&
        b.RAPIMV + b.RAPCUV + b.RAPUNV === b.RTOTAP,
      'Invalid tax breakdown ' + b.YEAR,
    );
    out.taxes.push({ key, b });
    previous = b.YEAR;
  }
  throw Error('Unterminated prior tax history');
}
async function acquireParcel({ input, params, tools }) {
  const id = input?.parcel_id;
  check(
    pin(id) &&
      Object.keys(input).join() === 'parcel_id' &&
      !Object.keys(params || {}).length,
    'Supply only the exact DeSoto parcel_id with its internal padding',
  );
  await read(id, async (name, fields) => {
    if (name !== 'record')
      await new Promise((resolve) => setTimeout(resolve, 1700));
    const reply = await tools.http.request({
      url,
      method: 'GET',
      multiValueQueryString: Object.fromEntries(
        Object.entries(fields).map(([k, v]) => [k, [String(v)]]),
      ),
    });
    check(reply.status === 200, 'Public record HTTP ' + reply.status);
    const result = reply.json();
    await tools.capture.save(name, reply);
    return result;
  });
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
