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
      !/^(?:KS |US |KANSAS )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
      /^(?:KS |US |KANSAS )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

function siteAddress(a) {
  // The street sometimes repeats the separate unit. Check both before splitting the street.
  if (
    typeof a.street !== 'string' ||
    (a.unit !== null && typeof a.unit !== 'string') ||
    a.state !== 'KS' ||
    (a.city !== null && typeof a.city !== 'string') ||
    typeof a.zip !== 'string' ||
    !place(clean(a.city) === 'UNINCORPORATED' ? '' : clean(a.city), a.zip) ||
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
      clean(a.city) === 'UNINCORPORATED' ? '' : clean(a.city),
      a.zip,
      a.state,
    ),
    county_name: 'Sedgwick',
  };
  return site;
}

function place(city, zip) {
  return (!city || /^[A-Z][A-Z '-]+$/.test(city)) && /^67\d{3}$/.test(zip);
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
  if (record.skip) return ctx.skip(record.skip);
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

// Original permit address only. Exclude geocoder matches and contact fields.
const url =
  'https://services9.arcgis.com/TuMyQVg8YRPEnbjv/arcgis/rest/services/sedgwick_county_building_permits/FeatureServer/0/query';
const fields =
  'A_P__,Issued_Dat,Address,Applicatio,Applicat_1,WorkType,RES_COM,Final_Date'.split(
    ',',
  );
const validNumber = (s) =>
  typeof s === 'string' && /^BLD[0-9]{4}-[0-9]{5}$/.test(s);
const validDate = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) &&
  new Date(s).toISOString().slice(0, 10) === s;
function issued(ms) {
  if (
    !Number.isSafeInteger(ms) ||
    ms % 86400000 !== 0 ||
    ms < 0 ||
    ms > 253402214400000
  )
    return null;
  return new Date(ms).toISOString().slice(0, 10);
}
function request(id, day) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: ["A_P__='" + id + "' AND Issued_Dat = DATE '" + day + "'"],
      outFields: [fields.join(',')],
      returnGeometry: ['false'],
      resultRecordCount: ['2'],
      f: ['json'],
    },
  };
}
function exact(data, id, day) {
  const a = data?.features?.[0]?.attributes;
  return (
    !data?.error &&
    !data?.exceededTransferLimit &&
    Array.isArray(data?.features) &&
    data.features.length === 1 &&
    a?.A_P__ === id &&
    issued(a.Issued_Dat) === day &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}
function verify(ctx, archive) {
  const id = archive.request_identifier;
  const where = archive.captures[0].request?.multiValueQueryString?.where?.[0];
  const day = /DATE '(\d{4}-\d\d-\d\d)'$/.exec(where)?.[1];
  if (!validNumber(id) || !validDate(day)) throw invalid;
  const req = request(id, day),
    data = evidence(ctx, 'permit', req);
  if (!exact(data, id, day)) throw invalid;
  const a = data.features[0].attributes;
  if (
    a.Applicat_1 !== 'BLD' ||
    ['Applicatio', 'RES_COM', 'WorkType', 'Final_Date'].some(
      (k) => a[k] !== null && typeof a[k] !== 'string',
    ) ||
    typeof a.Address !== 'string' ||
    /[\r\n]/.test(a.Address)
  )
    throw invalid;
  // Match a complete trailing place, never the geocoder's reconstructed label.
  const place =
    /^(.+) (WICHITA|BEL AIRE|GODDARD|MAIZE|DERBY|HAYSVILLE|MULVANE|VALLEY CENTER|PARK CITY|RIVERSIDE|KECHI|COLWICH|CLEARWATER|EASTBOROUGH|ANDALE|BENTLEY|CHENEY|GARDEN PLAIN|MOUNT HOPE|SEDGWICK|VIOLA|UNINCORPORATED) (KS) (67\d{3})$/.exec(
      clean(a.Address),
    );
  if (!place) throw invalid;
  const site = siteAddress({
    street: place[1],
    unit: null,
    city: place[2],
    state: place[3],
    zip: place[4],
  });
  const status = clean(a.Applicatio),
    final = clean(a.Final_Date);
  let close = null;
  if (final) {
    const m =
      /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: (?:[01]?\d|2[0-3]):[0-5]\d)?$/.exec(
        final,
      );
    if (!m) throw invalid;
    const date =
      m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0');
    if (!validDate(date) || date < day) throw invalid;
    if (status === 'CLOSED') close = date;
  }
  if (status === 'ISSUED' && final) throw invalid;
  const job = {
    permit_number: id,
    permit_issue_date: day,
    permit_close_date: close,
    improvement_type:
      a.RES_COM === 'RES'
        ? 'ResidentialConstruction'
        : a.RES_COM === 'COM'
          ? 'CommercialConstruction'
          : 'GeneralBuilding',
    improvement_action: a.WorkType === 'NEW' ? 'New' : null,
    improvement_status:
      status === 'ISSUED'
        ? 'Permitted'
        : status === 'CANCELLED'
          ? 'Cancelled'
          : null,
    completion_date: null,
    contractor_type: null,
  };
  return {
    job,
    site,
    file: {
      name: 'Sedgwick County building permit ' + id,
      original_url: href(req),
      document_type: 'BuildingPermit',
    },
  };
}
async function write(ctx, { job, site, file }, entity, link) {
  const trace = (key, entity, field) =>
    ctx.map('permit', ['features', 0, 'attributes', key], { entity, field });
  for (const [field, value] of Object.entries(site))
    if (value && !['county_name', 'country_code'].includes(field))
      trace('Address', 'normalized_address', field);
  for (const [field, key] of Object.entries({
    permit_number: 'A_P__',
    permit_issue_date: 'Issued_Dat',
    permit_close_date: 'Final_Date',
    improvement_type:
      job.improvement_type === 'GeneralBuilding' ? 'Applicat_1' : 'RES_COM',
    improvement_action: 'WorkType',
    improvement_status: 'Applicatio',
  }))
    if (job[field]) trace(key, 'property_improvement', field);
  const name = await entity('property_improvement', job);
  await link(
    'property_improvement_has_address',
    name,
    await entity('normalized_address', site),
  );
  await link('property_improvement_has_file', name, await entity('file', file));
}
