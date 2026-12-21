// Tippecanoe County Assessor Hub, Building Permit Research Public Facing.
const url =
  'https://services5.arcgis.com/iQpWpOwgM71J6wag/arcgis/rest/services/PERMIT_TOOL_OUTPUT_PUBLIC/FeatureServer/0/query';
const fields = [
  'GlobalID',
  'IssueDate',
  'PermitNumber',
  'PermitType',
  'parcel_id',
  'PropertyStreet',
  'PropertyCity',
];
const valid = (id) =>
  typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);
const query = (id) => ({
  where: ["GlobalID='" + id + "'"],
  outFields: [fields.join(',')],
  returnGeometry: ['false'],
  f: ['json'],
});
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|AND|OR|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Aly Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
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
    (!/[A-Z]/.test(name) && !(pre && post && /^\d{1,4}$/.test(name))) ||
    /\b(?:RD|CT|LN|DR|AVE|ST|WAY|CIR|PL|TRL|ROAD|DRIVE|STREET) +\d/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P\.? O\.? BOX|P\.?O\.? BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    /^(?:STREET|ROAD|DRIVE|LANE|UNSPECIFIED|NO SITUS|NOT LOCATED)$/.test(name) ||
    (!type &&
      !(pre && post && /^\d{1,4}$/.test(name)) &&
      !/\b(?:POINTE|BROADWAY)$/.test(name) &&
      !/^(?:IN |US |INDIANA )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state)
  )
    throw new InvalidEvidence('INVALID_SITUS');
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre || null,
    street_post_directional_text: post || null,
    street_suffix_type: suffix(type) || null,
    unit_identifier: unit || null,
    city_name: city,
    state_code: state,
    country_code: 'US',
    postal_code: zip,
    plus_four_postal_code: null,
    route_number:
      /^(?:IN |US |INDIANA )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function siteOf(a) {
  const line = clean(a.street);
  const marker = /(?:^| )(?:UNIT |SUITE |STE |APT |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/;
  if (/\b(?:HWY|HIGHWAY|ROUTE) #/.test(line)) throw new InvalidEvidence('AMBIGUOUS_ADDRESS');
  const inline = marker.exec(line);
  const unit = inline?.[1] || '';
  if (/^[A-Z]-[A-Z]$|^\d+-\d+$/.test(unit)) throw new InvalidEvidence('POSSIBLE_UNIT_RANGE');
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) &&
    (words.length > 2 || (pre && words.length === 2 && /^\d{1,4}$/.test(words[0])))
      ? words.pop()
      : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  const site = {
    ...address(number, pre, words.join(' '), type, post, unit, clean(a.city), a.zip, a.state),
    county_name: 'Tippecanoe',
  };
  return { site };
}
class InvalidEvidence extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
class TemporaryFailure extends Error {}

function readJson(ctx, name) {
  const raw = ctx.readCaptureBytes(name).toString();
  let data;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new InvalidEvidence('MALFORMED_JSON');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new InvalidEvidence('INVALID_RESPONSE');
  if ([429, 502, 503, 504].includes(data.error?.code)) throw new TemporaryFailure();
  if (data.error) throw new InvalidEvidence('SOURCE_ERROR');
  return data;
}

function parse(ctx, request) {
  const q = request?.multiValueQueryString;
  const id = /GlobalID='([^']+)'$/.exec(q?.where?.[0])?.[1];
  if (!valid(id)) throw new InvalidEvidence('INVALID_PERMIT_QUERY');
  const expected = query(id);
  if (
    request.method !== 'GET' ||
    request.url !== url ||
    Object.keys(request).some((k) => !['method', 'url', 'multiValueQueryString'].includes(k)) ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0],
    )
  )
    throw new InvalidEvidence('INVALID_CAPTURE_REQUEST');
  const selector = ctx.input.captures.request_identifier;
  if (selector != null && selector !== id)
    throw new InvalidEvidence('CONFLICTING_REQUEST_IDENTIFIER');

  const data = readJson(ctx, 'permit');
  if (data.exceededTransferLimit || !Array.isArray(data.features) || !data.features.length)
    throw new InvalidEvidence('MISSING_OR_TRUNCATED_ROWS');
  const rows = data.features.map((f) => f?.attributes);
  if (
    rows.some(
      (a) =>
        !a || Object.keys(a).length !== fields.length || fields.some((k) => !Object.hasOwn(a, k)),
    )
  )
    throw new InvalidEvidence('UNEXPECTED_FIELDS');
  const href =
    url +
    '?' +
    Object.entries(expected)
      .map(([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27'))
      .join('&');
  const a = rows[0];
  if (rows.length !== 1 || a.GlobalID !== id) throw new InvalidEvidence('CONFLICTING_PERMIT');
  if (a.PermitType === 'INTERNAL' && !a.PermitNumber) return { job: null };
  if (
    typeof a.PermitNumber !== 'string' ||
    !/^[A-Z0-9][A-Z0-9.\/-]{0,49}$/i.test(a.PermitNumber) ||
    !Number.isSafeInteger(a.IssueDate) ||
    a.IssueDate < Date.UTC(1901, 0, 1) ||
    a.IssueDate >= Date.UTC(2100, 0, 1)
  )
    throw new InvalidEvidence('INVALID_PERMIT');
  if (
    typeof a.parcel_id !== 'string' ||
    !/^79-\d{2}-\d{2}-\d{3}-\d{3}\.\d{3}-\d{3}$/.test(a.parcel_id) ||
    ![a.PropertyStreet, a.PropertyCity].every(
      (v) => typeof v === 'string' && v.trim() && !/[\r\n]/.test(v),
    )
  )
    throw new InvalidEvidence('INVALID_PERMIT_SITE');
  // Indiana's state parcel key (county 79) identifies Tippecanoe, IN.
  // The public permit layer has no property ZIP. Preserve the missing value.
  const { site } = siteOf({
    street: a.PropertyStreet,
    city: a.PropertyCity,
    state: 'IN',
    zip: null,
  });
  const kinds = {
    'RES ADDITION': ['BuildingAddition', 'Addition'],
    'COM ADDITION': ['BuildingAddition', 'Addition'],
    'RES REMODEL': ['ResidentialConstruction', 'Alteration'],
    'COM REMODEL': ['CommercialConstruction', 'Alteration'],
    'RES NEW CONSTRUCTION': ['ResidentialConstruction', 'New'],
    'COM NEW CONSTRUCTION': ['CommercialConstruction', 'New'],
    DEMOLITION: ['Demolition', 'Remove'],
    OUTBUILDING: ['GeneralBuilding', null],
    ELECTRICAL: ['Electrical', null],
    PLUMBING: ['Plumbing', null],
    ROOFING: ['Roofing', null],
    POOL: ['PoolSpaInstallation', null],
  };
  const kind = clean(a.PermitType);
  if (!Object.hasOwn(kinds, kind)) throw new InvalidEvidence('UNSUPPORTED_PERMIT_TYPE');
  const [improvement_type, improvement_action] = kinds[kind];
  // The assessor's review workflow cannot establish construction completion.
  const job = {
    permit_number: a.PermitNumber,
    permit_issue_date: new Date(a.IssueDate).toISOString().slice(0, 10),
    improvement_type,
    improvement_action,
    improvement_status: null,
    completion_date: null,
    contractor_type: null,
  };
  return { site, href, job, pin: a.parcel_id };
}

export async function handler(ctx) {
  const caps = ctx.input?.captures?.captures;
  if (!Array.isArray(caps) || caps.length !== 1 || caps[0]?.name !== 'permit')
    return ctx.reject('INVALID_CAPTURE_LIST');
  if (!ctx.input.capture_documents) return ctx.block('EMBED_CAPTURES_REQUIRED');
  if (!ctx.input.capture_documents.permit) return ctx.reject('MISSING_CAPTURE_DOCUMENT');
  let result;
  try {
    result = parse(ctx, caps[0].request);
  } catch (error) {
    if (error instanceof InvalidEvidence) return ctx.reject(error.code);
    if (error instanceof TemporaryFailure) return ctx.retry('SOURCE_TEMPORARILY_UNAVAILABLE');
    throw error;
  }

  const trace = (row, key, entity, field) =>
    ctx.map('permit', ['features', row, 'attributes', key], { entity, field });
  const { site, href } = result;
  const link = (type, from, to) =>
    ctx.writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  const req = 'source_http_request';
  async function entity(type, value, key = type) {
    await ctx.writeJson(key, value);
    await link(type + '_has_source_http_request', key, req);
    return key;
  }

  if (!result.job) return ctx.skip('NOT_AN_ISSUED_PERMIT');
  const { job, pin } = result;
  trace(0, 'parcel_id', 'parcel', 'parcel_identifier');
  for (const [field, key] of Object.entries({
    permit_number: 'PermitNumber',
    permit_issue_date: 'IssueDate',
    improvement_type: 'PermitType',
    improvement_action: 'PermitType',
  }))
    if (job[field] != null) trace(0, key, 'property_improvement', field);
  const i = 0;

  for (const field of [
    'street_number',
    'street_name',
    'street_pre_directional_text',
    'street_post_directional_text',
    'street_suffix_type',
    'unit_identifier',
    'route_number',
  ])
    if (site[field]) trace(i, 'PropertyStreet', 'normalized_address', field);
  trace(i, 'PropertyCity', 'normalized_address', 'city_name');

  trace(i, 'parcel_id', 'normalized_address', 'county_name');
  trace(i, 'parcel_id', 'normalized_address', 'state_code');

  await ctx.writeJson(req, caps[0].request);
  await link('source_http_request_has_source_document', req, ctx.input.capture_documents.permit);

  await entity('property_improvement', job);
  await link(
    'parcel_has_property_improvement',
    await entity('parcel', { parcel_identifier: pin }),
    'property_improvement',
  );
  await link(
    'property_improvement_has_address',
    'property_improvement',
    await entity('normalized_address', site),
  );
  await link(
    'property_improvement_has_file',
    'property_improvement',
    await entity('file', {
      name: 'Tippecanoe County Assessor permit ' + job.permit_number,
      original_url: href,
    }),
  );
}
