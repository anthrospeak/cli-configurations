// City of Saint Paul, Approved Building Permits. Include the publisher's disclaimer with redistribution.
const url =
  'https://services1.arcgis.com/9meaaHE3uiba0zr8/arcgis/rest/services/Approved_Building_Permits/FeatureServer/0/query';
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
// City item 85d285812604427c9270ea44842081d0 describes Central time exported as UTC.
// For this post-2014 archive, DST starts on March's second Sunday and ends on November's first.
function midnight(date) {
  if (
    typeof date !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(date) ||
    date < '2015-01-01' ||
    !Number.isFinite(Date.parse(date)) ||
    day(Date.parse(date)) !== date
  )
    throw invalidSourceRecord;
  const base = Date.parse(date);
  const sunday = (month, start) => {
    const first = Date.UTC(Number(date.slice(0, 4)), month, start);
    return first + ((7 - new Date(first).getUTCDay()) % 7) * 86400000;
  };
  return base + (base > sunday(2, 8) && base <= sunday(10, 1) ? 5 : 6) * 3600000;
}
function localDay(ms) {
  if (!Number.isSafeInteger(ms) || ms <= 0) throw Error('Missing permit date');
  return day(ms < midnight(day(ms)) ? ms - 86400000 : ms);
}
function dates(from, to) {
  const start = midnight(from);
  midnight(to);
  if (from > to) throw Error('Reversed dates');
  const end = midnight(day(Date.parse(to) + 86400000));
  const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  return "ISSUEDATE >= TIMESTAMP '" + stamp(start) + "' AND ISSUEDATE < TIMESTAMP '" + stamp(end) + "'";
}
function where(row) {
  if (
    !row ||
    Array.isArray(row) ||
    Object.keys(row).sort().join() !== 'issued,object_id,parcel_id,permit_number' ||
    typeof row.object_id !== 'string' ||
    !/^\d{1,10}$/.test(row.object_id) ||
    typeof row.permit_number !== 'string' ||
    !/^\d{2}-\d{6}$/.test(row.permit_number) ||
    !(
      row.parcel_id === null ||
      (typeof row.parcel_id === 'string' && /^(?!0{12})\d{12}$/.test(row.parcel_id))
    )
  )
    throw invalidSourceRecord;
  return (
    'OBJECTID=' +
    row.object_id +
    " AND PERMITNUMBER='" +
    row.permit_number +
    "' AND PIN " +
    (row.parcel_id === null ? 'IS NULL' : "='" + row.parcel_id + "'") +
    ' AND ' +
    dates(row.issued, row.issued)
  );
}
function identify(a) {
  if (!Number.isSafeInteger(a.OBJECTID) || a.OBJECTID < 1) throw Error('Missing permit object ID');
  const row = {
    issued: localDay(a.ISSUEDATE),
    object_id: String(a.OBJECTID),
    permit_number: a.PERMITNUMBER,
    parcel_id: a.PIN,
  };
  where(row);
  return row;
}
function query(filter, fields) {
  return {
    where: [filter],
    outFields: [fields],
    returnGeometry: ['false'],
    orderByFields: ['OBJECTID ASC'],
    f: ['json'],
  };
}
function records(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((x) => x.attributes);
}
const clean = (v) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
const upper = (v) => clean(v).toUpperCase();
const placeholder =
  /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|TBD|UNNAMED|UNAVAILABLE|VARIOUS|MULTIPLE|UNADDRESSED|VACANT|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO VALUE|N A|NA|UNK|PENDING|TBA|BOX|LOT|TRACT)\b/;
const suffixes = {
  AVENUE: 'Ave',
  STREET: 'St',
  LANE: 'Ln',
  CIRCLE: 'Cir',
  DRIVE: 'Dr',
  ROAD: 'Rd',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  HIGHWAY: 'Hwy',
  TRAIL: 'Trl',
  PLACE: 'Pl',
  PARKWAY: 'Pkwy',
  WAY: 'Way',
  TERRACE: 'Ter',
  PATH: 'Path',
  COVE: 'Cv',
  RUN: 'Run',
  MANOR: 'Mnr',
  EXTENSION: 'Ext',
  CREST: 'Crst',
  JUNCTION: 'Jct',
  PASS: 'Pass',
  CROSSING: 'Xing',
  SQUARE: 'Sq',
  POINT: 'Pt',
  RIDGE: 'Rdg',
  LOOP: 'Loop',
  CURVE: 'Curv',
  GROVE: 'Grv',
  PARK: 'Park',
  PLAZA: 'Plz',
  WALK: 'Walk',
  BEND: 'Bnd',
  VIEW: 'Vw',
  HOLLOW: 'Holw',
  HEIGHTS: 'Hts',
  VALLEY: 'Vly',
};
function suffix(v) {
  const key = upper(v);
  if (!key) return null;
  const value = suffixes[key] || Object.values(suffixes).find((x) => x.toUpperCase() === key);
  if (!value) throw Error('Unrecognized street type');
  return value;
}
function site(raw) {
  const s = upper(raw).replace(/\./g, '');
  const m = /^([1-9]\d*) (.+?)(?: (?:UNIT |APT |STE |SUITE |# *)([A-Z0-9-]+))?$/.exec(s);
  if (!m || placeholder.test(s) || /^0+$/.test(m[3]))
    throw Error('Missing or placeholder permit address');
  const words = m[2].split(' ');
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const post = dir.test(words.at(-1)) ? words.pop() : null;
  const kind = suffix(words.pop());
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null;
  const name = words.join(' ');
  if (
    !kind ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|STE|UNIT|SUITE|APARTMENT|BLDG|AND|N|S|E|W|NE|NW|SE|SW|\d+)\b/.test(name)
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    county_name: 'Ramsey',
    state_code: 'MN',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: kind,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: null,
  };
}
function improvement(a, row) {
  const folder = upper(a.FOLDER_TYPE),
    work = upper(a.WORK_TYPE),
    desc = upper(a.FOLDERDESCRIPTION);
  const status = upper(a.STATUS);
  const type = {
    'ELECTRICAL PERMIT': 'Electrical',
    'MECHANICAL PERMIT': 'MechanicalHVAC',
    'FENCE PERMIT': 'Fencing',
    'DEMOLITION PERMIT': 'Demolition',
    'WARM AIR, VENTILATION & GENERAL SHEET': 'MechanicalHVAC',
    'FIRE ENGINEERING': 'FireProtectionSystem',
  }[folder];
  const item = {
    permit_issue_date: row.issued,
    permit_number: row.permit_number,
    improvement_type: type || null,
    improvement_status:
      {
        'ACTIVE/ISSUED': 'Permitted',
        FINALED: 'Completed',
        CANCELLED: 'Cancelled',
        CANCELED: 'Cancelled',
        'ON HOLD': 'OnHold',
      }[status] || null,
    completion_date: null,
    contractor_type: null,
    improvement_action: null,
  };
  if (folder === 'BUILDING PERMIT') {
    item.improvement_type = /\b(?:REROOF|RE-ROOF|ROOFS?|ROOFING|SHINGLES)\b/.test(desc)
      ? 'Roofing'
      : /\bADDITION\b/.test(work)
        ? 'BuildingAddition'
        : /\b(?:DWELLING|RESIDENTIAL)\b/.test(upper(a.SUB_TYPE))
          ? 'ResidentialConstruction'
          : 'GeneralBuilding';
  }
  if (folder.startsWith('PLUMBING/')) {
    if (/\b(?:GAS LINE|GAS PIPING)\b/.test(desc)) item.improvement_type = 'GasInstallation';
    else if (/PLUMBING|WATER/.test(upper(a.SUB_TYPE))) item.improvement_type = 'Plumbing';
  }
  const action = work.replace(/^(?:EXPRESS|RESIDENTIAL|COMMERCIAL) /, '');
  item.improvement_action =
    {
      NEW: 'New',
      REPLACE: 'Replacement',
      REPAIR: 'Repair',
      REMODEL: 'Alteration',
      ALTER: 'Alteration',
      ADDITION: 'Addition',
      DEMOLITION: 'Remove',
    }[action] || null;
  if (action === 'REPAIR/ALTER' || action === 'REPAIR') {
    const replacement = /\b(?:REROOF|RE-ROOF|REPLACEMENT|REPLACE|REPLACING|REPLACED)\b/.test(desc);
    const alteration = /\b(?:REMODEL|REMODELING|ALTERATION)\b/.test(desc);
    const repair = /\bREPAIRS?\b/.test(desc);
    if (replacement && !alteration && !repair) item.improvement_action = 'Replacement';
    else if (repair && !alteration && !replacement) item.improvement_action = 'Repair';
    else if (
      action === 'REPAIR/ALTER' &&
      (alteration || /\b(?:INSTALL|INSTALLED|ADDING|HARD WIRE)\b/.test(desc)) &&
      !repair &&
      !replacement
    )
      item.improvement_action = 'Alteration';
  }
  if (a.FINALDATE != null) {
    const final = localDay(a.FINALDATE);
    if (final < row.issued || item.improvement_status === 'Cancelled')
      throw invalidSourceRecord;
    if (status === 'FINALED') item.permit_close_date = final;
  }
  return item;
}
function contractor(a) {
  // This field commonly combines a contact with a business. Only retain a
  // clearly separated uppercase firm or an unmistakable standalone company.
  const text = clean(a.CONTRACTORNAME);
  if (!/\b(?:LLC|INC|CORP|LTD|LLP)\.?$/.test(text)) return null;
  const split = /^(?:[A-Z][a-z]+ ){2,3}([A-Z0-9][A-Z0-9 '&.-]+)$/.exec(text);
  if (split) return split[1];
  if (
    /^(?:[A-Z]+ (?:WIRE|ROOFING|ELECTRIC|PLUMBING|HEATING|CONSTRUCTION)|[0-9]+|[A-Z]&[A-Z]) /.test(text)
  )
    return text;
  return null;
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures;
  const req = captures[0]?.request,
    q = req?.multiValueQueryString;
  const rows = records(JSON.parse(await readCapture('permit')));
  if (
    rows.length !== 1 ||
    captures.length !== 1 ||
    captures[0].name !== 'permit' ||
    !input.capture_documents.permit ||
    req?.url !== url ||
    req.method !== 'GET' ||
    !q
  )
    throw invalidSourceRecord;
  const a = rows[0],
    row = identify(a);
  const expected = query(where(row), '*');
  if (
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    throw Error('Conflicting permit request');
  const addr = site(a.ADDRESS),
    item = improvement(a, row);
  let seq = 0;
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq });
  const source = 'source_http_request_permit';
  const add = async (k, v) => {
    await writeJson(k, v);
    await link(k + '_has_source_http_request', k, source);
  };
  await writeJson(source, req);
  await link('source_http_request_has_source_document', source, input.capture_documents.permit);
  await add('property_improvement', item);
  await add('normalized_address', addr);
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address');
  if (row.parcel_id) {
    await add('parcel', { parcel_identifier: row.parcel_id });
    await link('parcel_has_property_improvement', 'parcel', 'property_improvement');
  }
  const name = contractor(a);
  if (name) {
    await add('company', { name, sunbiz_document_number: null });
    await link('property_improvement_has_contractor', 'property_improvement', 'company');
  }
  const args = Object.entries(expected).map(
    ([k, [v]]) => k + '=' + encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'),
  );
  await add('file', {
    name: 'Saint Paul permit ' + row.permit_number + '.json',
    original_url: url + '?' + args.join('&'),
  });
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
