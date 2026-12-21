const required = ['permit'];
const clean = (v) =>
  typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : '';
const dirs = /^(N|S|W|E|NE|NW|SE|SW)$/;
const suffixes =
  'Ave Blvd Cir Ct Cv Dr Hwy Ln Loop Pkwy Pl Plz Rd St Ter Trl Way'.split(' ');
function address(value) {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) throw invalid;
  const line = clean(value);
  if (
    /\b(?:NO ADDRESS|NO NAME|VACANT|UNNAMED|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNADDRESSED|NONE|VARIOUS|MULTIPLE|PENDING|TBD|TBA|N A|NULL|UNK|ADDRESS|PO BOX|P O BOX|TEST|X+)\b/.test(
      line.replaceAll('.', ''),
    )
  )
    throw invalid;
  const marker = / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  const unit = marker.exec(line)?.[1] ?? null;
  const words = line.replace(marker, '').split(' ');
  const number = words.shift();
  const pre = dirs.test(words[0]) ? words.shift() : null;
  const post = dirs.test(words.at(-1)) ? words.pop() : null;
  const last = words.at(-1);
  const suffix =
    last === 'PLAZA' ? 'Plz' : suffixes.find((s) => s.toUpperCase() === last);
  if (suffix) words.pop();
  const name = words.join(' ');
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !suffix ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:PARCEL|LOT|BLDG|UNIT|TRLR|APT|STE|SUITE|SPACE|BOX|N|S|W|E|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (unit && /^0+$/.test(unit))
  )
    throw invalid;
  // Both Las Cruces layers give street lines only. Never use mailing locality fields.
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    route_number: null,
    county_name: 'Doña Ana',
    state_code: 'NM',
    country_code: 'US',
  };
}
function traceAddress(site, trace, key) {
  for (const field of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'street_pre_directional_text',
    'street_post_directional_text',
    'unit_identifier',
  ])
    if (site[field]) trace(key, 'normalized_address', field);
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
  if (!record) return ctx.skip('UNSUPPORTED_PERMIT_TYPE');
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

// City of Las Cruces, historical TIDD issued building permits.
const url =
  'https://services1.arcgis.com/ejcbAsQEUUGWEyzb/arcgis/rest/services/Building_Permits_in_TIDD__by_FY__WFL1/FeatureServer/13/query';
const validNumber = (n) =>
  typeof n === 'string' && /^[A-Z0-9][A-Z0-9.-]{1,64}$/.test(n);
function day(t) {
  if (
    !Number.isSafeInteger(t) ||
    ![0, 6, 7].includes((t % 86400000) / 3600000) ||
    t < Date.UTC(1900, 0, 1) ||
    t >= Date.UTC(2100, 0, 1)
  )
    throw invalid;
  return new Date(t).toISOString().slice(0, 10);
}
function nextDay(date) {
  return new Date(Date.parse(date + 'T00:00:00Z') + 86400000)
    .toISOString()
    .slice(0, 10);
}
function request(number, issueDate) {
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [
        "Permit_Number='" +
          number +
          "' AND Issued_Date >= DATE '" +
          issueDate +
          "' AND Issued_Date < DATE '" +
          nextDay(issueDate) +
          "'",
      ],
      outFields: [
        'Permit_Number,Issued_Date,Permit_Location,Permit_Type,RecTypeGrp,TotalFeeInvoiced',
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
  const where = archive.captures[0].request?.multiValueQueryString?.where?.[0];
  const date = /Issued_Date >= DATE '(\d{4}-\d\d-\d\d)'/.exec(where)?.[1];
  if (!date || day(Date.parse(date + 'T00:00:00Z')) !== date) throw invalid;
  const req = request(number, date),
    data = evidence(ctx, 'permit', req);
  const a = data.features?.[0]?.attributes;
  if (
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    a?.Permit_Number !== number ||
    day(a.Issued_Date) !== date ||
    typeof a.Permit_Type !== 'string' ||
    typeof a.RecTypeGrp !== 'string' ||
    (a.TotalFeeInvoiced !== null &&
      (!Number.isFinite(a.TotalFeeInvoiced) || a.TotalFeeInvoiced < 0))
  )
    throw invalid;
  const site = address(a.Permit_Location);
  const types = {
    ELECTRICAL: 'Electrical',
    PLUMBING: 'Plumbing',
    MECHANICAL: 'MechanicalHVAC',
    'FIRE ALARM': 'FireProtectionSystem',
    'FIRE SPRINKLER': 'FireProtectionSystem',
    ROOFING: 'Roofing',
    DEMOLITION: 'Demolition',
    SOLAR: 'Solar',
  };
  const groups = {
    'PV SYSTEM': 'Solar',
    COMMERCIAL: 'CommercialConstruction',
    RESIDENTIAL: 'ResidentialConstruction',
  };
  const actions = {
    ALTERATION: 'Alteration',
    ADDITION: 'Addition',
    NEW: 'New',
    REPAIR: 'Repair',
    REPLACEMENT: 'Replacement',
  };
  const type = clean(a.Permit_Type),
    group = clean(a.RecTypeGrp);
  if (!Object.hasOwn(types, type) && !Object.hasOwn(groups, group)) return null;
  const improvement = {
    permit_number: number,
    permit_issue_date: date,
    improvement_type: types[type] ?? groups[group],
    improvement_action: actions[type] ?? null,
    improvement_status: 'Permitted',
    completion_date: null,
    contractor_type: null,
  };
  if (a.TotalFeeInvoiced !== null) improvement.fee = a.TotalFeeInvoiced;
  return {
    site,
    improvement,
    key: types[type] ? 'Permit_Type' : 'RecTypeGrp',
    file: {
      name: 'Las Cruces TIDD permit ' + number,
      original_url: href(req),
      document_type: 'BuildingPermit',
    },
  };
}
async function write(ctx, { site, improvement, key, file }, entity, link) {
  const trace = (key, entity, field) =>
    ctx.map('permit', ['features', 0, 'attributes', key], { entity, field });
  traceAddress(site, trace, 'Permit_Location');
  const job = 'property_improvement';
  trace('Permit_Number', job, 'permit_number');
  trace('Issued_Date', job, 'permit_issue_date');
  trace('Issued_Date', job, 'improvement_status');
  trace(key, job, 'improvement_type');
  if (improvement.improvement_action)
    trace('Permit_Type', job, 'improvement_action');
  if (improvement.fee != null) trace('TotalFeeInvoiced', job, 'fee');
  await entity(job, improvement);
  await link(
    'property_improvement_has_address',
    job,
    await entity('normalized_address', site),
  );
  await link('property_improvement_has_file', job, await entity('file', file));
}
