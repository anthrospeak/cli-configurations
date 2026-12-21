const url =
  'https://services.arcgis.com/afSMGVsC7QlRK1kZ/arcgis/rest/services/CCS_Permits/FeatureServer/0/query';
function day(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) throw Error('Invalid Minneapolis permit date');
  return new Date(ms).toISOString().slice(0, 10);
}
function checkDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(s) || day(Date.parse(s)) !== s)
    throw invalidSourceRecord;
}
function range(from, to) {
  checkDate(from);
  checkDate(to);
  if (from > to) throw Error('Reversed dates');
  return (
    "issueDate >= DATE '" + from + "' AND issueDate < DATE '" + day(Date.parse(to) + 86400000) + "'"
  );
}
function selection(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'issued,object_id,parcel_id,permit_number' ||
    typeof row.object_id !== 'string' ||
    !/^[1-9]\d{0,9}$/.test(row.object_id) ||
    typeof row.permit_number !== 'string' ||
    !/^BLDG[0-9]{4,12}$/.test(row.permit_number) ||
    typeof row.parcel_id !== 'string' ||
    !/^(?!0{13})[0-9]{13}$/.test(row.parcel_id)
  )
    throw invalidSourceRecord;
  return (
    'OBJECTID=' +
    row.object_id +
    " AND permitNumber='" +
    row.permit_number +
    "' AND APN='" +
    row.parcel_id +
    "' AND " +
    range(row.issued, row.issued)
  );
}
function identify(a) {
  if (!Number.isSafeInteger(a.OBJECTID)) throw Error('Missing source object ID');
  const row = {
    object_id: String(a.OBJECTID),
    permit_number: a.permitNumber,
    parcel_id: a.APN,
    issued: day(a.issueDate),
  };
  selection(row);
  return row;
}
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ');
function site(line) {
  const raw = clean(line).toUpperCase();
  const placeholder =
    /\b(?:TBD|UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|VACANT|NONE|NULL|UNNAMED|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO LOCATION|NOT AVAILABLE|UNADDRESSED|UNDETERMINED|TBA|MULTIPLE|VARIOUS|N A|NA|PENDING|BOX|LOT|TRACT)\b/;
  if (placeholder.test(raw)) throw Error('Placeholder site');
  const m =
    /^([1-9]\d{0,6}) ([A-Z0-9 .'-]+?)(?: (?:# *|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(raw);
  if (!m || (m[3] && /^(?:0+|-+)$/.test(m[3]))) throw Error('Invalid street or unit');
  const words = m[2].replace(/\./g, '').split(' ');
  const dir = /^(N|E|S|W|NE|NW|SE|SW)$/;
  const post = dir.test(words.at(-1)) ? words.pop() : null;
  const suffixes =
    'Ave Blvd Ct Cir Dr Ln Pl Pkwy Rd St Ter Trl Way Rdg Path Hwy Cv Loop Pt Grv Sq Pass Run Xing Walk Gln'.split(
      ' ',
    );
  const token = words.pop();
  const suffix =
    suffixes.find((s) => s.toUpperCase() === token) ||
    {
      LA: 'Ln',
      AV: 'Ave',
      TERR: 'Ter',
      TR: 'Trl',
      AVENUE: 'Ave',
      STREET: 'St',
      DRIVE: 'Dr',
      ROAD: 'Rd',
    }[token];
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null;
  const name = words.join(' ');
  if (
    !suffix ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|SUITE|STE|APT|AND|N|E|S|W|NE|NW|SE|SW|\d+)\b/.test(name) ||
    !/^\w[\w' -]*$/.test(name)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'MN',
    county_name: 'Hennepin',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: m[3] || null,
    route_number: null,
  };
}
async function writer({ input, writeJson, writeRelationship }) {
  let serial = 0;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++serial });
  const captures = input.captures.captures;
  const sources = new Map();
  for (const { name, request } of captures) {
    if (sources.has(name) || request.method !== 'GET' || !input.capture_documents[name])
      throw Error('Unexpected or missing capture');
    const id = 'source_http_request_' + name;
    sources.set(name, id);
    await writeJson(id, request);
    await link('source_http_request_has_source_document', id, input.capture_documents[name]);
  }
  async function add(type, value, names, key = type) {
    await writeJson(key, value);
    for (const name of names) await link(type + '_has_source_http_request', key, sources.get(name));
    return key;
  }
  return { add, link, captures };
}
async function mapPreparedRecord(ctx) {
  const { add, link, captures } = await writer(ctx);
  const req = captures[0]?.request,
    q = req?.multiValueQueryString;
  const data = JSON.parse(await ctx.readCapture('permit'));
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    req.url !== url ||
    q.where.length !== 1 ||
    q.outFields.join() !== '*' ||
    q.returnGeometry.join() !== 'false' ||
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes;
  const row = identify(a);
  if (selection(row) !== q.where[0]) throw invalidSourceRecord;
  const address = site(a.Display);
  const status = clean(a.status).toUpperCase();
  const milestone = clean(a.milestone).toUpperCase();
  const completed = a.completeDate == null ? null : day(a.completeDate);
  const cancelled = /^CANCEL+ED$/.test(status) || /^CANCEL+ED$/.test(milestone);
  if (completed && (a.completeDate < a.issueDate || cancelled || status !== 'CLOSED'))
    throw Error('Conflicting final inspection date or status');
  const type =
    {
      Res: 'ResidentialConstruction',
      Commercial: 'CommercialConstruction',
      Plumbing: 'Plumbing',
      Mechanical: 'MechanicalHVAC',
      Electrical: 'Electrical',
    }[a.permitType] || null;
  const action =
    {
      Remodel: 'Alteration',
      New: 'New',
      Addition: 'Addition',
      Repair: 'Repair',
      Replace: 'Replacement',
      Demo: 'Remove',
    }[a.workType] || null;
  const item = {
    permit_number: a.permitNumber,
    permit_issue_date: row.issued,
    improvement_type: type,
    improvement_action: action,
    contractor_type: null,
    improvement_status: cancelled
      ? 'Cancelled'
      : completed
        ? 'Completed'
        : status === 'ISSUED'
          ? 'Permitted'
          : null,
    completion_date: completed,
  };
  const work = clean(a.comments).toUpperCase();
  // Miscellaneous permits often identify a specific trade and action only in the scope.
  if (a.workType === 'Misc') {
    const roofing = /\b(?:REROOF|RE-ROOF|SHINGLES?|ROOFING|ROOF)\b/.test(work);
    const exterior = /\b(?:STUCCO|SIDING|WINDOWS?|EXTERIOR DOORS?)\b/.test(work);
    if (roofing !== exterior)
      item.improvement_type = roofing ? 'Roofing' : 'ExteriorOpeningsAndFinishes';
    const replacement = /\b(?:REPLACE|REPLACING|REPLACEMENT|REROOF|RE-ROOF)\b/.test(work);
    const repair = /\bREPAIRS?\b/.test(work);
    if (replacement !== repair) item.improvement_action = replacement ? 'Replacement' : 'Repair';
  }
  if (a.totalFees != null) {
    if (!Number.isFinite(a.totalFees) || a.totalFees < 0) throw Error('Invalid permit fee');
    item.fee = a.totalFees;
  }
  // City metadata defines completeDate as final inspection passed and automatic closure.
  if (completed) {
    item.final_inspection_date = completed;
    item.permit_close_date = completed;
  }
  const source = ['permit'];
  await add('property_improvement', item, source);
  await add('normalized_address', address, source);
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address');
  await add('parcel', { parcel_identifier: row.parcel_id }, source);
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement');
  if (completed) {
    await add(
      'inspection',
      { permit_number: row.permit_number, completed_date: completed, inspection_status: 'Passed' },
      source,
    );
    await link('property_improvement_has_inspection', 'property_improvement', 'inspection');
  }
  const fileUrl =
    url +
    '?where=' +
    encodeURIComponent(q.where[0]).replace(/'/g, '%27') +
    '&outFields=%2A&returnGeometry=false&orderByFields=OBJECTID%20ASC&f=json';
  await add('file', { name: 'CCS permit ' + row.permit_number, original_url: fileUrl }, source);
  await link('property_improvement_has_file', 'property_improvement', 'file');
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
