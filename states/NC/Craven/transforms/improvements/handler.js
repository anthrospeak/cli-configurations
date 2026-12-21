const required = ['as400'];
// The six-character map segment includes significant spaces.
const valid = (id) =>
  typeof id === 'string' &&
  /^[1-9]-[A-Z0-9][A-Z0-9 -]{5}-[A-Z0-9][A-Z0-9-]{0,7}$/.test(id);

const url =
  'https://gis.cravencountync.gov/arcgis/rest/services/mMaps/Property/MapServer/26/query';
const fields = 'permitId,ISSDA,APPDAT,PARCID,PADDR,BPPTD,PMTFE';
const stamp = (s) => '  ' + s.slice(2).replaceAll('-', '');
function date(s) {
  if (typeof s !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(s)) return null;
  const t = Date.parse(s + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s
    ? s
    : null;
}
function issue(s) {
  if (typeof s !== 'string' || !/^  \d{6}$/.test(s)) return null;
  return date('20' + s.slice(2, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6));
}
// OBJECTID is rebuilt by the county. Use the dated permit and trade instead.
function key(day, number, trade) {
  if (
    !date(day) ||
    typeof number !== 'string' ||
    !/^\d{1,2} +\d{8}$/.test(number) ||
    typeof trade !== 'string' ||
    !/^[A-Z0-9 ()&./-]{1,120}$/.test(trade)
  )
    return null;
  return [day, number, trade].join('|');
}
function split(id) {
  const [day, number, trade] = typeof id === 'string' ? id.split('|') : [];
  return typeof id === 'string' && key(day, number, trade) === id
    ? [day, number, trade]
    : null;
}
function request(id) {
  const [day, number, trade] = split(id);
  const where =
    "ISSDA='" +
    stamp(day) +
    "' AND permitId='" +
    number +
    "' AND BPPTD='" +
    trade +
    "'";
  return {
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [where],
      outFields: [fields],
      returnGeometry: ['false'],
      f: ['json'],
    },
  };
}
function detail(data, id) {
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    !data.features.length
  )
    return null;
  const first = data.features[0]?.attributes;
  for (const feature of data.features) {
    const a = feature?.attributes;
    if (
      !a ||
      !valid(a.PARCID) ||
      key(issue(a.ISSDA), a.permitId, a.BPPTD) !== id ||
      Object.keys(a).sort().join() !== fields.split(',').sort().join() ||
      Object.keys(a).some((k) => a[k] !== first[k])
    )
      return null;
  }
  return first;
}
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
    VIEW: 'Vw',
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

function siteAddress(raw) {
  if (
    typeof raw !== 'string' ||
    /[\r\n]/.test(raw) ||
    placeholder.test(clean(raw))
  )
    throw invalid;
  const marker = / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/;
  const line = clean(raw),
    unit = marker.exec(line)?.[1] || null;
  const words = line.replace(marker, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) ? words.shift() : null;
  const post = direction.test(words.at(-1)) ? words.pop() : null;
  const type = suffix(words.at(-1));
  if (type) words.pop();
  const name = words.join(' ');
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^99999/.test(number) ||
    !type ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    words.some((w) => direction.test(w)) ||
    /\b(?:BOX|LOT|BLDG|APT|STE|UNIT|SUITE|TRLR|AND|OR|RD|DR|LN|AVE|CT)\b/.test(
      name,
    ) ||
    /^0+$/.test(unit)
  )
    throw invalid;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Craven',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: type,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number:
      type === 'Hwy'
        ? (/^(?:NC|US) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null)
        : null,
  };
}
function traceAddress(ctx, source, key, site) {
  for (const field of [
    'street_number',
    'street_name',
    'street_suffix_type',
    'unit_identifier',
    'street_pre_directional_text',
    'street_post_directional_text',
    'route_number',
  ])
    if (site[field])
      ctx.map(source, ['features', 0, 'attributes', key], {
        entity: 'normalized_address',
        field,
      });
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
  if (record.skip === 'NO_PERMIT_SITE') return ctx.skip('NO_PERMIT_SITE');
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
const money = (v) =>
  Number.isFinite(v) &&
  v >= 0 &&
  v <= 1e12 &&
  Math.abs(v * 100 - Math.round(v * 100)) < 0.0001;

function verify(ctx, archive) {
  const id = archive.request_identifier;
  // ISSDA only stores two year digits. Never publish a future interpretation.
  if (!split(id) || split(id)[0] > new Date().toISOString().slice(0, 10))
    throw invalid;
  const a = detail(evidence(ctx, 'as400', request(id)), id);
  if (
    !a ||
    (ctx.input.parcel != null &&
      ctx.input.parcel.parcel_identifier !== a.PARCID)
  )
    throw invalid;
  if (a.PADDR == null || a.PADDR === '') return { skip: 'NO_PERMIT_SITE' };
  const site = siteAddress(a.PADDR);
  if (typeof a.BPPTD !== 'string' || !a.BPPTD.trim()) throw invalid;
  const kind =
    /^(ELECTRICAL|MECHANICAL|PLUMBING|BUILDING) (COMMERCIAL|RESIDENTIAL) PERMIT$/.exec(
      clean(a.BPPTD),
    );
  const type = kind
    ? {
        ELECTRICAL: 'Electrical',
        MECHANICAL: 'MechanicalHVAC',
        PLUMBING: 'Plumbing',
        BUILDING:
          kind[2] === 'RESIDENTIAL'
            ? 'ResidentialConstruction'
            : 'CommercialConstruction',
      }[kind[1]]
    : null;
  const value = {
    permit_number: a.permitId,
    permit_issue_date: issue(a.ISSDA),
    improvement_type: type,
    improvement_status: null,
    completion_date: null,
    contractor_type: null,
  };
  if (a.PMTFE != null) {
    if (!money(a.PMTFE)) throw invalid;
    value.fee = a.PMTFE;
  }
  if (a.APPDAT != null && a.APPDAT !== 0) {
    if (!Number.isInteger(a.APPDAT) || a.APPDAT < 0 || a.APPDAT > 999999)
      throw invalid;
    const s = String(a.APPDAT).padStart(6, '0');
    const applied = date(
      '20' + s.slice(4) + '-' + s.slice(0, 2) + '-' + s.slice(2, 4),
    );
    if (!applied || applied > value.permit_issue_date) throw invalid;
    value.application_received_date = applied;
  }
  return { site, value, a };
}
async function write(ctx, { site, value, a }, entity, link) {
  traceAddress(ctx, 'as400', 'PADDR', site);
  const trace = (k, entity, field) =>
    ctx.map('as400', ['features', 0, 'attributes', k], { entity, field });
  trace('PARCID', 'parcel', 'parcel_identifier');
  for (const [k, field] of [
    ['permitId', 'permit_number'],
    ['ISSDA', 'permit_issue_date'],
    ['APPDAT', 'application_received_date'],
    ['PMTFE', 'fee'],
    ['BPPTD', 'improvement_type'],
  ])
    if (value[field] != null) trace(k, 'property_improvement', field);
  await entity('property_improvement', value);
  await link(
    'parcel_has_property_improvement',
    await entity('parcel', { parcel_identifier: a.PARCID }),
    'property_improvement',
  );
  await link(
    'property_improvement_has_address',
    'property_improvement',
    await entity('normalized_address', site),
  );
}
