const origin = 'https://aca-prod.accela.com';
const exportUrl = origin + '/UG/Export2CSV.ashx';
function iso(date) {
  const m = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(date);
  if (!m) throw Error('Missing record date');
  const value = [m[3], m[1], m[2]].join('-');
  if (new Date(value).toISOString().slice(0, 10) !== value)
    throw invalidSourceRecord;
  return value;
}
function parse(text) {
  const rows = [];
  let quoted = false,
    row = [],
    field = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(field.trim());
      field = '';
      if (c === '\n') {
        rows.push(row);
        row = [];
      }
    } else field += c;
  }
  if (quoted) throw Error('Truncated permit export');
  if (field.trim() || row.length) rows.push([...row, field.trim()]);
  const header = rows.shift();
  if (
    header?.join('|') !==
    'Date|Permit Number|Permit Type|Status|Address|Short Notes|'
  )
    throw invalidSourceRecord;
  const seen = new Set();
  const records = rows.map((fields) => {
    const [date, number, type, status, address, notes] = fields;
    if (
      fields.length !== 7 ||
      fields[6] ||
      !number ||
      !type ||
      !status ||
      seen.has(number)
    )
      throw Error('Incomplete or duplicate Wyandotte permit row');
    seen.add(number);
    return { date: iso(date), number, type, status, address, notes };
  });
  if (!records.length || records.some((r) => r.date !== records[0].date))
    throw invalidSourceRecord;
  return records;
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|WITHHELD|CONFIDENTIAL|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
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
function address(number, pre, name, type, post, unit, city, zip, state = 'KS') {
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    [name, unit, city].some((x) => invalid.test(x.replaceAll('.', ''))) ||
    /\b(?:P O BOX|PO BOX|PARCEL|LOT|APT|UNIT|SUITE|STE|BLDG|TRLR|N|E|S|W|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    (type && !suffix(type)) ||
    (!type && !/^(?:KS |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
    (pre && !direction.test(pre)) ||
    (post && !direction.test(post)) ||
    /^(?:UNIT|APT|SUITE|STE|LOT|BLDG)$/.test(unit) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit))) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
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
      /^(?:KS |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function site(raw) {
  const match = /^(.+), ([A-Z ]+),? KS (66\d{3}(?:-\d{4})?)$/.exec(clean(raw));
  if (
    !match ||
    match[2] !== 'KANSAS CITY' ||
    !/^(?:6610[1-69]|6611[12]|66012|66217)(?:-\d{4})?$/.test(match[3])
  )
    throw Error('Missing or conflicting Wyandotte situs locality');
  const unit = /(?: |, )(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9-]+)$/;
  const words = match[1].replace(unit, '').split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 2 ? words.shift() : '';
  const post =
    direction.test(words.at(-1)) && words.length > 2 ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      number,
      pre,
      words.join(' '),
      type,
      post,
      unit.exec(match[1])?.[1] || '',
      match[2],
      match[3],
    ),
    county_name: 'Wyandotte',
  };
}

const numberPattern = /^[A-Z]+\d{2}-\d{4,6}$/;
const kinds = {
  'Private Demolition': 'Demolition',
  'Electrical Permit': 'Electrical',
  'Plumbing Permit': 'Plumbing',
  'Mechanical Permit': 'MechanicalHVAC',
  'Gas Permit': 'GasInstallation',
  Residential: 'GeneralBuilding',
  'New Single Family': 'ResidentialConstruction',
  'Residential Re Roof': 'Roofing',
  'Commercial Re Roof': 'Roofing',
  'Commercial New Non-Residential Building': 'CommercialConstruction',
  'Commercial Interior Remodel-Repair': 'GeneralBuilding',
  'Commercial Attached Addition-Enlarge Footprint': 'BuildingAddition',
  'Residential Attached Addition-Enlarge Footprint': 'BuildingAddition',
  'Residential Interior Remodel-Repair': 'GeneralBuilding',
  'Fire Suppression': 'FireProtectionSystem',
  'Grading-Excavation': 'SiteDevelopment',
};
function eligible(row) {
  return (
    numberPattern.test(row.number) &&
    Object.hasOwn(kinds, row.type) &&
    ['Issued', 'Inspections Completed', 'Finaled', 'Completed'].includes(
      row.status,
    )
  );
}

// UG describes Date as the record creation date. Inspections completed
// alone does not establish a project completion or close date.
function improvement(row) {
  return {
    permit_number: row.number,
    improvement_type: kinds[row.type],
    improvement_status:
      row.status === 'Issued'
        ? 'Permitted'
        : row.status === 'Inspections Completed'
          ? null
          : 'Completed',
    improvement_action:
      row.type === 'Private Demolition'
        ? 'Remove'
        : /\bNew\b/.test(row.type)
          ? 'New'
          : kinds[row.type] === 'BuildingAddition'
            ? 'Addition'
            : null,
    completion_date: null,
    contractor_type: null,
  };
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures,
    req = captures[0]?.request;
  if (
    captures.length !== 1 ||
    captures[0].name !== 'permits' ||
    req?.method !== 'GET' ||
    req.url !== exportUrl ||
    !/^\d{2,4}$/.test(req.multiValueQueryString?.flag?.[0])
  )
    throw invalidSourceRecord;
  const rows = parse(await readCapture('permits'));
  const row = rows.find((r) => r.number === input.captures.request_identifier);
  if (!row || !eligible(row))
    throw invalidSourceRecord;
  const address = site(row.address);
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to });
  const source = 'source_http_request_permits';
  await writeJson(source, req);
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents.permits,
  );
  const data = {
    normalized_address: address,
    property_improvement: improvement(row),
    file: {
      name:
        'Wyandotte County building permit export ' +
        row.date +
        ' ' +
        row.number,
      document_type: 'BuildingPermit',
    },
  };
  for (const [key, value] of Object.entries(data)) {
    await writeJson(key, value);
    await link(key + '_has_source_http_request', key, source);
  }
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  );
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
