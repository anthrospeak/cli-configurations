const required = ['permit'];
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const placeholder =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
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
function address(number, pre, name, type, post, unit, city, zip, state) {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    /^(?:STREET|ROAD|DRIVE|LANE|HIGHWAY|UNKN|TBD|TO BE DETERMINED|NOT ON FILE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(
      name,
    ) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => placeholder.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY)$/.test(name) &&
      !/^(?:GA |US |GEORGIA )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalid;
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
      /^(?:GA |US |GEORGIA )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

function siteAddress(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  if (
    typeof a.street !== 'string' ||
    (a.unit !== null && typeof a.unit !== 'string') ||
    a.state !== 'GA' ||
    typeof a.city !== 'string' ||
    typeof a.zip !== 'string' ||
    !place(clean(a.city), a.zip) ||
    /[\r\n]/.test(a.street.trim())
  )
    throw invalid;
  const line = clean(a.street);
  const marker =
    /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HWY|HIGHWAY|ROUTE) #/.test(line)) throw invalid;
  const inline = marker.exec(line);
  const separate = clean(a.unit);
  const unit = marker.exec(separate)?.[1] || separate;
  if (inline && separate && inline[1] !== unit) throw invalid;
  if (
    separate &&
    !/^(?:(?:UNIT |SUITE |STE |APT |# ?))?[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(
      separate,
    )
  )
    throw invalid;
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  const site = {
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
    county_name: 'Muscogee',
  };
  return site;
}

function place(city, zip) {
  return (
    (city === 'COLUMBUS' && /^3190[134679]$|^3191[79]$/.test(zip)) ||
    (city === 'MIDLAND' && zip === '31820') ||
    (city === 'UPATOI' && zip === '31829') ||
    (city === 'FORT BENNING' && zip === '31905')
  );
}

function sameRequest(actual, expected) {
  if (!expected?.multiValueQueryString) return false;
  const q = actual?.multiValueQueryString,
    fields = expected.multiValueQueryString;
  return (
    actual?.method === 'GET' &&
    actual.url === expected.url &&
    actual.body == null &&
    actual.json == null &&
    actual.headers == null &&
    q &&
    Object.keys(q).length === Object.keys(fields).length &&
    Object.keys(fields).every(
      (k) =>
        Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === fields[k][0],
    )
  );
}

const invalid = Symbol('invalid'),
  transient = Symbol('transient');
function evidence(ctx, name, expected) {
  const capture = ctx.input.captures.captures.find((c) => c.name === name);
  if (!sameRequest(capture?.request, expected)) throw invalid;
  const text = ctx.readCaptureBytes(name).toString();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw invalid;
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) throw transient;
  if (!data || data.error || data.exceededTransferLimit) throw invalid;
  return data;
}
function href(req) {
  return (
    req.url +
    '?' +
    Object.entries(req.multiValueQueryString)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&')
  );
}
export async function handler(ctx) {
  const archive = ctx.input?.captures;
  if (!Array.isArray(archive?.captures))
    return ctx.block('UNSUPPORTED_ARCHIVE');
  const names = archive.captures.map((c) => c?.name).sort();
  if (
    names.length !== required.length ||
    names.some((n, i) => n !== required[i])
  )
    return ctx.reject('INVALID_CAPTURE_SET');
  if (names.some((n) => !ctx.input.capture_documents?.[n]))
    return ctx.block('EMBED_CAPTURES_REQUIRED');
  let record;
  try {
    record = verify(ctx, archive);
  } catch (e) {
    if (e === invalid) return ctx.reject('INVALID_SOURCE_EVIDENCE');
    if (e === transient) return ctx.retry('SOURCE_TEMPORARY');
    throw e;
  }
  if (!record) return ctx.skip('NO_RECORDED_SALE');
  const link = (type, from, to) =>
    ctx.writeRelationship({ name: [type, from, to].join('_'), type, from, to });
  const req = (n) => 'source_http_request_' + n;
  for (const c of archive.captures) {
    await ctx.writeJson(req(c.name), c.request);
    await link(
      'source_http_request_has_source_document',
      req(c.name),
      ctx.input.capture_documents[c.name],
    );
  }
  async function entity(type, value, source = required[0], name = type) {
    await ctx.writeJson(name, value);
    await link(type + '_has_source_http_request', name, req(source));
    return name;
  }
  await write(ctx, record, entity, link);
}

// Columbus Consolidated Government, archived active building permits.
// USER_Per_4 is the first source date. The truncated aliases do not
// establish issue or closing semantics, so use it only as a list key.
const url =
  'https://services2.arcgis.com/hKwZvjnqryeqGRIt/arcgis/rest/services/Building_Permits/FeatureServer/0/query';
const validNumber = (n) =>
  typeof n === 'string' && /^[A-Z0-9][A-Z0-9.-]{1,64}$/.test(n);
function day(t) {
  if (
    !Number.isSafeInteger(t) ||
    t % 86400000 !== 0 ||
    t < Date.UTC(1900, 0, 1) ||
    t >= Date.UTC(2100, 0, 1)
  )
    throw invalid;
  return new Date(t).toISOString().slice(0, 10);
}
function request(number) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["USER_Permi='" + number + "'"],
      outFields: [
        'USER_Permi,USER_Addre,USER_City,USER_State,USER_Zipco,USER_Add_1,USER_Per_1,USER_Per_2,USER_Per_3,USER_Per_4,USER_Per_5,USER_Per_6',
      ],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}

function verify(ctx, archive) {
  const number = archive.request_identifier;
  if (!validNumber(number)) throw invalid;
  const req = request(number),
    data = evidence(ctx, 'permit', req);
  const a = data.features?.[0]?.attributes;
  if (
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    a?.USER_Permi !== number ||
    a.USER_Per_3 !== 'Active' ||
    !Number.isInteger(a.USER_Zipco) ||
    typeof a.USER_Add_1 !== 'string' ||
    typeof a.USER_Per_5 !== 'string' ||
    typeof a.USER_Per_1 !== 'string'
  )
    throw invalid;
  const start = day(a.USER_Per_4);
  if (a.USER_Per_6 != null && day(a.USER_Per_6) < start) throw invalid;
  const site = siteAddress({
    street: a.USER_Addre,
    unit: null,
    city: a.USER_City,
    state: a.USER_State,
    zip: String(a.USER_Zipco),
  });
  if (
    clean(a.USER_Add_1) !==
    clean(a.USER_Addre) + ' ' + site.city_name + ', GA ' + site.postal_code
  )
    throw invalid;
  const types = {
    'Residential Building': 'ResidentialConstruction',
    'Commercial Building': 'CommercialConstruction',
    'Building Moving': 'StructureMove',
    Demolition: 'Demolition',
    'Swimming Pool': 'PoolSpaInstallation',
  };
  if (!Object.hasOwn(types, a.USER_Per_1)) throw invalid;
  const action = [
    'New',
    'Replacement',
    'Repair',
    'Alteration',
    'Addition',
    'Remove',
  ].includes(a.USER_Per_5)
    ? a.USER_Per_5
    : null;

  // A specific scope can refine a broad building category.
  const description = clean(a.USER_Per_2);
  const scope = /\bSOLAR (?:PANEL|PV|SYSTEM)S?\b/.test(description)
    ? 'Solar'
    : /\b(?:WINDOW|WINDOWS|EXTERIOR DOORS?)\b/.test(description) &&
        /\bREPLAC(?:E|EMENT|EMENTS|ING)\b/.test(description)
      ? 'ExteriorOpeningsAndFinishes'
      : null;
  const improvement = {
    permit_number: number,
    improvement_type: scope ?? types[a.USER_Per_1],
    improvement_action: action,
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
  };
  return {
    site,
    improvement,
    file: {
      name: number + ' ' + a.USER_Per_1,
      original_url: href(req),
      document_type: 'BuildingPermit',
    },
  };
}
async function write(ctx, { site, improvement, file }, entity, link) {
  const trace = (key, entity, field) =>
    ctx.map('permit', ['features', 0, 'attributes', key], { entity, field });
  const job = 'property_improvement';
  trace('USER_Permi', job, 'permit_number');
  trace('USER_Per_1', job, 'improvement_type');
  if (
    ['Solar', 'ExteriorOpeningsAndFinishes'].includes(
      improvement.improvement_type,
    )
  )
    trace('USER_Per_2', job, 'improvement_type');
  if (improvement.improvement_action)
    trace('USER_Per_5', job, 'improvement_action');
  trace('USER_Per_3', job, 'improvement_status');
  for (const [key, field] of [
    ['USER_City', 'city_name'],
    ['USER_State', 'state_code'],
    ['USER_Zipco', 'postal_code'],
  ])
    trace(key, 'normalized_address', field);
  for (const field of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'unit_identifier',
    'route_number',
  ])
    if (site[field]) trace('USER_Addre', 'normalized_address', field);
  const id = await entity('property_improvement', improvement);
  await link(
    'property_improvement_has_address',
    id,
    await entity('normalized_address', site),
  );
  await link('property_improvement_has_file', id, await entity('file', file));
}
