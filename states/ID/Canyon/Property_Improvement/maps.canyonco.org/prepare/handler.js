const clean = (x) => (typeof x === 'string' ? x.trim().toUpperCase().replace(/\s+/g, ' ') : '');
const placeholder =
  /\b(?:N\/?A|NONE|NULL|TBD|TBA|UNKNOWN|UNASSIGNED|UNAVAILABLE|UNDETERMINED|VACANT|UNNAMED|MULTIPLE|VARIOUS|TEST|TEMPORARY|REDACTED|PENDING|INVALID|NOT (?:ASSIGNED|AVAILABLE)|NO (?:ADDRESS|SITUS|STREET)|BOX|X{2,})\b/;
const suffix = {
  DR: 'Dr',
  ST: 'St',
  AVE: 'Ave',
  RD: 'Rd',
  WAY: 'Way',
  PL: 'Pl',
  LN: 'Ln',
  CT: 'Ct',
  CIR: 'Cir',
  LOOP: 'Loop',
  BLVD: 'Blvd',
  PLZ: 'Plz',
  TER: 'Ter',
  TRL: 'Trl',
  PKWY: 'Pkwy',
  PASS: 'Pass',
  PATH: 'Path',
  DRIVE: 'Dr',
  STREET: 'St',
  ROAD: 'Rd',
  AVENUE: 'Ave',
  COURT: 'Ct',
  LANE: 'Ln',
};
function site(line, city = null, zip = null, plus = null) {
  const x = clean(line);
  const m =
    /^([1-9]\d{0,5}) (.+?)(?: (?:APT|UNIT|SPACE|STE|SUITE|#) *([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(x);
  if (
    !m ||
    placeholder.test(x) ||
    /^9{5,}$/.test(m[1]) ||
    /\b(?:APT|UNIT|SPACE|STE|SUITE|BLDG|LOT|PMB)\b/.test(m[2]) ||
    (m[3] && /^(?:0+|APT|UNIT|SPACE|STE|SUITE)$/.test(m[3]))
  )
    throw Error('Missing, multiple or ambiguous situs');
  const parts = m[2].split(' '),
    dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null;
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null;
  const route = /^(?:US )?HWY ([1-9]\d*)$/.exec(parts.join(' '));
  const type = route ? null : suffix[parts.pop()];
  const name = parts.join(' ');
  if (
    (!route && !type) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:N|S|E|W|NE|NW|SE|SW)\b/.test(name)
  )
    throw Error('Unsupported street');
  return {
    street_number: m[1],
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: type,
    route_number: route?.[1] ?? null,
    unit_identifier: m[3] ?? null,
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: plus,
    state_code: 'ID',
    county_name: 'Canyon',
    country_code: 'US',
  };
}
const url =
  'https://maps.canyonco.org/arcgisserver/rest/services/DSD/Building_Permits_NEW_2023/FeatureServer/1/query';
function dateOf(ms) {
  if (!Number.isSafeInteger(ms) || ms % 86400000 !== 0 || ms <= 0) throw Error('Invalid county date');
  return new Date(ms).toISOString().slice(0, 10);
}
function time(s) {
  if (typeof s !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(s) || dateOf(Date.parse(s)) !== s)
    throw Error('Invalid permit day');
  return Date.parse(s);
}
function identity(r) {
  if (
    !Number.isSafeInteger(r.BP_ObjectID) ||
    r.BP_ObjectID <= 0 ||
    typeof r.BP_PermitNumber !== 'string' ||
    !/^BP20\d\d-\d{3,6}$/.test(r.BP_PermitNumber)
  )
    throw Error('Invalid building permit identity');
  return {
    request_identifier: r.BP_PermitNumber,
    record_id: String(r.BP_ObjectID),
    issued: dateOf(r.PermitIssuedDate),
  };
}
function where(item) {
  const { request_identifier, record_id, issued } = item;
  if (typeof record_id !== 'string' || String(Number(record_id)) !== record_id)
    throw Error('Expected text record number');
  identity({
    BP_PermitNumber: request_identifier,
    BP_ObjectID: Number(record_id),
    PermitIssuedDate: time(issued),
  });
  return (
    "BP_PermitNumber='" +
    request_identifier +
    "' AND BP_ObjectID=" +
    record_id +
    " AND PermitIssuedDate=DATE '" +
    issued +
    "'"
  );
}
function features(body) {
  if (body.error || body.exceededTransferLimit || !Array.isArray(body.features))
    throw Error('Incomplete permit response');
  return body.features.map((f) => f.attributes);
}
function read(body, clause) {
  const rows = features(body);
  if (rows.length !== 1 || where(identity(rows[0])) !== clause)
    throw Error('Missing or conflicting permit');
  const r = rows[0];
  if (r.PemitIssued !== 'Permit Issued' || r.Permits !== r.BP_PermitNumber)
    throw Error('Unconfirmed issue or inconsistent permit');
  const pin = r.BP_ParcelNumber;
  if (
    typeof pin !== 'string' ||
    !/^(?!00000000)\d{8}[ A-Z]\d$/.test(pin) ||
    r.BP_Parcels !== pin ||
    r.PIN !== pin ||
    r.ACCOUNT !== r.BP_ParcelNumber1 ||
    r.ACCOUNT !== 'R' + pin.replace(' ', '0')
  )
    throw Error('Ambiguous permit parcel');
  const m = /^([^,]+), ([A-Z][A-Z '-]*?)(?: ID)?(?: (83\d{3})(?:-?(\d{4}))?)?$/.exec(
    clean(r.BP_Address),
  );
  if (
    !m ||
    placeholder.test(m[2]) ||
    !/^(?:CALDWELL|NAMPA|MIDDLETON|WILDER|MELBA|STAR|PARMA|NOTUS|GREENLEAF|HOMEDALE|KUNA|EMMETT|MERIDIAN)$/.test(
      m[2],
    )
  )
    throw Error('Missing or ambiguous permit city');
  const address = site(m[1], m[2], m[3] || null, m[4] && m[4] !== '0000' ? m[4] : null);
  return { r, address };
}
async function query(tools, clause, fields) {
  const reply = await tools.http.request({
    url,
    method: 'GET',
    multiValueQueryString: {
      where: [clause],
      outFields: [fields],
      returnGeometry: ['true'],
      outSR: ['4326'],
      f: ['json'],
    },
  });
  if (reply.status !== 200) throw Error('Permit HTTP ' + reply.status);
  return reply;
}
export async function list({ from, to, params, tools }) {
  if (Object.keys(params ?? {}).length || time(from) > time(to))
    throw Error('Expected only inclusive permit issue dates');
  const output = [],
    ids = new Set();
  for (let day = time(from); day <= time(to); day += 86400000) {
    const reply = await query(
      tools,
      "PermitIssuedDate=DATE '" + dateOf(day) + "'",
      'BP_PermitNumber,BP_ObjectID,PermitIssuedDate',
    );
    for (const row of features(reply.json())) {
      const item = identity(row);
      if (item.issued !== dateOf(day) || ids.has(item.request_identifier))
        throw Error('Unexpected day or duplicate permit');
      ids.add(item.request_identifier);
      output.push(item);
    }
  }
  return output.sort(
    (a, b) =>
      a.issued.localeCompare(b.issued) || a.request_identifier.localeCompare(b.request_identifier),
  );
}
export async function fetch({ input, params, tools }) {
  if (
    !input ||
    Array.isArray(input) ||
    Object.keys(input).sort().join() !== 'issued,record_id,request_identifier' ||
    Object.keys(params ?? {}).length
  )
    throw Error('Only a permit list row is supported');
  const clause = where(input);
  const reply = await query(tools, clause, '*');
  read(reply.json(), clause);
  await tools.capture.save('permit', reply);
}
