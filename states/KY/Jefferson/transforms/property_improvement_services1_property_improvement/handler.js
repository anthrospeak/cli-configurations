// Louisville Metro Active Construction Permits. ObjectId can change on refresh.
// The publisher identifies permits by PERMIT_NUMBER.
const url =
  'https://services1.arcgis.com/79kfd2K6fskCAkyg/arcgis/rest/services/active_construction_permits/FeatureServer/0/query';
function date(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    new Date(value).toISOString().slice(0, 10) !== value ||
    value < '1901-01-01'
  )
    throw invalidSourceRecord;
  return value;
}
function row(a) {
  if (
    typeof a?.PERMIT_NUMBER !== 'string' ||
    !/^(?=.*\d)[A-Z0-9][A-Z0-9-]{2,48}$/.test(a.PERMIT_NUMBER) ||
    !Number.isSafeInteger(a.ISSUE_DATE)
  )
    throw Error('Invalid issued permit');
  // Local midnight falls on the same UTC date in Kentucky.
  return {
    permit_number: a.PERMIT_NUMBER,
    issue_date: date(new Date(a.ISSUE_DATE).toISOString().slice(0, 10)),
  };
}
const tomorrow = (d) =>
  new Date(Date.parse(d) + 86400000).toISOString().slice(0, 10);
function windowFor(d) {
  return (
    "ISSUE_DATE >= TIMESTAMP '" +
    d +
    " 00:00:00' AND ISSUE_DATE < TIMESTAMP '" +
    tomorrow(d) +
    " 00:00:00'"
  );
}
function request(id, day) {
  return {
    f: ['json'],
    where: ["PERMIT_NUMBER='" + id + "' AND " + windowFor(day)],
    outFields: ['*'],
    returnGeometry: ['false'],
  };
}
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((x) => x.attributes);
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/;
const types =
  'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Holw Hwy Knl Ln Lndg Loop Park Plz Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(
    ' ',
  );
const suffix = (s) =>
  ({
    PKY: 'Pkwy',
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
function address(number, pre, name, type, post, unit, city, zip, state = 'KY') {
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
    (!type &&
      name !== 'BROADWAY' &&
      !/^(?:KY |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
      /^(?:KY |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function site(a) {
  const city = clean(a.CITY);
  if (
    a.STATE !== 'KY' ||
    !city ||
    typeof a.ZIPCODE !== 'string' ||
    !/^(?:402\d\d|400(?:14|23|25|27|41|59)|401(?:18|77))(?:-\d{4})?$/.test(
      a.ZIPCODE,
    ) ||
    (a.LATITUDE != null &&
      (!Number.isFinite(a.LATITUDE) ||
        a.LATITUDE < 37.98 ||
        a.LATITUDE > 38.41)) ||
    (a.LONGITUDE != null &&
      (!Number.isFinite(a.LONGITUDE) ||
        a.LONGITUDE < -85.98 ||
        a.LONGITUDE > -85.39))
  )
    throw invalidSourceRecord;
  // ADDRESS ends in a comma and apartment on multi-unit permits.
  const match =
    /^([^,]+?)(?:(?:, | (?:APT |UNIT |SUITE |STE |# ?))([A-Z0-9-]+))?$/.exec(
      clean(a.ADDRESS),
    );
  if (!match) throw Error('Ambiguous permit address');
  const words = match[1].split(' '),
    number = words.shift();
  const pre = direction.test(words[0]) && words.length > 1 ? words.shift() : '';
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
      match[2] || '',
      city,
      a.ZIPCODE.replace(/-0000$/, ''),
      a.STATE,
    ),
    county_name: 'Jefferson',
  };
}
function category(type) {
  if (/^Electrical /.test(type)) return 'Electrical';
  if (/^HVAC |^Mechanical Refrigeration$/.test(type)) return 'MechanicalHVAC';
  if (/^PoolSpa /.test(type)) return 'PoolSpaInstallation';
  if (/ Addition$/.test(type)) return 'BuildingAddition';
  if (/^Commercial /.test(type)) return 'CommercialConstruction';
  if (/^Residential /.test(type)) return 'ResidentialConstruction';
  if (/^Fire (Detection|Suppression System)$/.test(type))
    return 'FireProtectionSystem';
  return (
    new Map([
      ['Wrecking Permit', 'Demolition'],
      ['Fence', 'Fencing'],
      ['Building Moving', 'StructureMove'],
      ['Parking Lot', 'SiteDevelopment'],
      ['Retaining Wall', 'GeneralBuilding'],
      ['Cell Tower', 'GeneralBuilding'],
      ['Change of Use', 'AdministrativeApproval'],
    ]).get(type) ?? null
  );
}
function action(type, work) {
  const primary = / (New|Addition|Alteration)$/.exec(type)?.[1];
  const detail = new Map([
    ['NEW', 'New'],
    ['REPLACEMENT', 'Replacement'],
    ['REPLACEMNT', 'Replacement'],
    ['ADDITION', 'Addition'],
    ['ALTERATION', 'Alteration'],
    ['EMERGENCY REPAIR', 'Repair'],
    ['REWIRE', 'Alteration'],
  ]).get(clean(work));
  if (primary && detail && primary !== detail)
    throw Error('Conflicting work and permit types');
  return primary || detail || (type === 'Wrecking Permit' ? 'Remove' : null);
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [c, ...extra] = input.captures.captures;
  const q = c?.request?.multiValueQueryString;
  const [, id, day] =
    /^PERMIT_NUMBER='([A-Z0-9-]+)' AND ISSUE_DATE >= TIMESTAMP '(\d{4}-\d{2}-\d{2}) /.exec(
      q?.where?.[0],
    ) || [];
  const expected = request(id, date(day));
  if (
    !id ||
    extra.length ||
    c.name !== 'permit' ||
    c.request.method !== 'GET' ||
    c.request.url !== url ||
    c.request.body != null ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some(
      (k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]),
    )
  )
    throw invalidSourceRecord;
  const records = features(JSON.parse(await readCapture('permit')));
  const a = records[0],
    entry = row(a);
  if (
    records.length !== 1 ||
    entry.permit_number !== id ||
    entry.issue_date !== day ||
    a.PERMIT_STATUS !== 'Issued' ||
    !clean(a.PERMIT_TYPE) ||
    a.PERMIT_TYPE === 'Tax Moratorium'
  )
    throw invalidSourceRecord;
  const location = site(a);
  const p = {
    permit_number: id,
    permit_issue_date: entry.issue_date,
    improvement_type: category(a.PERMIT_TYPE),
    improvement_status: 'Permitted',
    improvement_action: action(a.PERMIT_TYPE, a.WORK_TYPE),
    application_received_date: null,
    completion_date: null,
    contractor_type: null,
  };
  if (a.PERMIT_FEE != null) {
    if (!Number.isFinite(a.PERMIT_FEE) || a.PERMIT_FEE < 0)
      throw Error('Invalid permit fee');
    p.fee = a.PERMIT_FEE;
  }
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to });
  async function entity(type, value) {
    await writeJson(type, value);
    await link(type + '_has_source_http_request', type, 'source_http_request');
  }
  await writeJson('source_http_request', c.request);
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.permit,
  );
  await entity('normalized_address', location);
  await entity('property_improvement', p);
  await link(
    'property_improvement_has_address',
    'property_improvement',
    'normalized_address',
  );
  const href =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0]).replace(/'/g, '%27').replaceAll('*', '%2A'),
      )
      .join('&');
  await entity('file', {
    name: 'Louisville Metro Active Construction Permits ' + id,
    file_format: null,
    original_url: href,
  });
  await link('property_improvement_has_file', 'property_improvement', 'file');
  const contractor = a.CONTRACTOR?.trim();
  if (
    /^[A-Z0-9 .,&'-]+\b(?:LLC|INC\.?|CORP\.?|CORPORATION|LTD\.?|COMPANY|HVAC|CONSTRUCTION|ELECTRIC|PLUMBING|CONTRACTING|HEATING & COOLING)$/i.test(
      contractor,
    )
  ) {
    await entity('company', { name: contractor, sunbiz_document_number: null });
    await link(
      'property_improvement_has_contractor',
      'property_improvement',
      'company',
    );
  }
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
