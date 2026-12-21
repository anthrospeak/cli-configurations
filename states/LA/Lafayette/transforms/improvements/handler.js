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
function address(number, pre, name, type, post, unit) {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    /^\d+ /.test(name) ||
    /^(?:STREET|ROAD|DRIVE|LANE|HIGHWAY|UNKN|TBD|TO BE DETERMINED|NOT ON FILE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(
      name,
    ) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit].some((x) => placeholder.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|BLK|BLOCK|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type &&
      !/\b(?:POINTE|BROADWAY|BAYOU)$/.test(name) &&
      !/^(?:LA |US |LOUISIANA )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit)))
  )
    throw invalid;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: null,
    state_code: 'LA',
    country_code: 'US',
    postal_code: null,
    plus_four_postal_code: null,
    route_number:
      /^(?:LA |US |LOUISIANA )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(
        name,
      )?.[1] ?? null,
  };
}

// LCG publishes one street line, sometimes followed by a trailing comma.
// Reject block references, ranges and multiple locations rather than choosing a site.
function siteAddress(raw) {
  if (typeof raw !== 'string' || /[\r\n]/.test(raw)) throw invalid;
  const line = clean(raw).replace(/,$/, '').trim();
  const marker =
    / (?:# ?|(?:UNIT|APT|SUITE|STE) #? ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HIGHWAY|HWY|ROUTE) #/.test(line)) throw invalid;
  const unit = marker.exec(line)?.[1] || '';
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : '';
  const post =
    words.length > 2 && direction.test(words.at(-1)) ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(number, pre, words.join(' '), type, post, unit),
    county_name: 'Lafayette',
  };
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
  'https://services.arcgis.com/fOr4AY8t0ujnJsua/arcgis/rest/services/Permits010107_12312017/FeatureServer/0/query';
const fields = 'PERMIT_NO,ISSUED,SITE_ADDR,PermitType,PermitSubType'.split(',');
const validNumber = (s) =>
  typeof s === 'string' && /^[A-Z]{2,6}[0-9]{4}-[0-9]{3,6}$/.test(s);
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
      where: ["PERMIT_NO='" + id + "' AND ISSUED = DATE '" + day + "'"],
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
    a?.PERMIT_NO === id &&
    issued(a.ISSUED) === day &&
    Object.keys(a).length === fields.length &&
    fields.every((k) => Object.hasOwn(a, k))
  );
}

function verify(ctx, archive) {
  const id = archive.request_identifier,
    where = archive.captures[0].request?.multiValueQueryString?.where?.[0];
  const day = /DATE '(\d{4}-\d\d-\d\d)'$/.exec(where)?.[1];
  if (!validNumber(id) || !validDate(day)) throw invalid;
  const req = request(id, day),
    data = evidence(ctx, 'permit', req);
  if (!exact(data, id, day)) throw invalid;
  const a = data.features[0].attributes;
  if (
    [a.PermitType, a.PermitSubType].some(
      (v) => v !== null && typeof v !== 'string',
    )
  )
    throw invalid;
  if (a.SITE_ADDR === null || a.SITE_ADDR === '')
    return { skip: 'NO_PERMIT_SITE' };
  const site = siteAddress(a.SITE_ADDR);
  const type = clean(a.PermitType),
    sub = clean(a.PermitSubType);
  // Trade permits on the same project carry the general project's type.
  const prefix = /^[A-Z]+/.exec(id)[0];
  const trade = {
    ELE: 'Electrical',
    PLB: 'Plumbing',
    MEC: 'MechanicalHVAC',
    MH: 'MobileHomeRV',
  };
  let category = trade[prefix] ?? null,
    action = null,
    key = 'PERMIT_NO';
  if (prefix === 'BLD') {
    key = 'PermitType';
    if (type.includes('DEMOLISH')) {
      category = 'Demolition';
      action = 'Remove';
    } else if (sub === 'SWIMMING POOL') {
      category = 'PoolSpaInstallation';
      key = 'PermitSubType';
    } else if (/^(NEW RESIDENTIAL|RES )/.test(type))
      category = 'ResidentialConstruction';
    else if (/^(NEW COMMERCIAL|COMM )/.test(type))
      category = 'CommercialConstruction';
    else {
      category = 'GeneralBuilding';
      key = 'PERMIT_NO';
    }
    if (type === 'NEW RESIDENTIAL' || type === 'NEW COMMERCIAL') action = 'New';
  }
  return {
    site,
    key,
    job: {
      permit_number: id,
      permit_issue_date: day,
      improvement_status: 'Permitted',
      improvement_type: category,
      improvement_action: action,
      completion_date: null,
      contractor_type: null,
    },
    file: {
      name: 'Lafayette Consolidated Government permit ' + id,
      original_url: href(req),
      document_type: 'BuildingPermit',
    },
  };
}
async function write(ctx, { site, key, job, file }, entity, link) {
  const trace = (k, entity, field) =>
    ctx.map('permit', ['features', 0, 'attributes', k], { entity, field });
  for (const [field, value] of Object.entries(site))
    if (value && !['country_code', 'county_name', 'state_code'].includes(field))
      trace('SITE_ADDR', 'normalized_address', field);
  for (const [field, k] of Object.entries({
    permit_number: 'PERMIT_NO',
    permit_issue_date: 'ISSUED',
    improvement_status: 'ISSUED',
    improvement_type: key,
    improvement_action: 'PermitType',
  }))
    if (job[field]) trace(k, 'property_improvement', field);
  const root = await entity('property_improvement', job);
  await link(
    'property_improvement_has_address',
    root,
    await entity('normalized_address', site),
  );
  await link('property_improvement_has_file', root, await entity('file', file));
}
