const clean = (x) => (typeof x === 'string' ? x.trim().toUpperCase().replace(/\s+/g, ' ') : '');
const placeholder =
  /\b(?:N\/?A|NONE|NULL|TBD|TBA|UNKNOWN|UNK|UNASSIGNED|NOT KNOWN|PLACEHOLDER|NO SITE|NO STREET|NO NUMBER|UNDEVELOPED|UNAVAILABLE|UNDETERMINED|VACANT|UNNAMED|MULTIPLE|VARIOUS|TEST|TEMPORARY|REDACTED|PENDING|INVALID|NOT (?:ASSIGNED|AVAILABLE)|NO (?:ADDRESS|SITUS|STREET)|BOX|X{2,})\b/;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
    throw invalidSourceRecord;
  return body.features.map((f) => f.attributes);
}
function read(body, clause) {
  const rows = features(body);
  if (rows.length !== 1 || where(identity(rows[0])) !== clause)
    throw invalidSourceRecord;
  const r = rows[0];
  if (r.PemitIssued !== 'Permit Issued' || r.Permits !== r.BP_PermitNumber)
    throw invalidSourceRecord;
  const pin = r.BP_ParcelNumber;
  if (
    typeof pin !== 'string' ||
    !/^(?!00000000)\d{8}[ A-Z]\d$/.test(pin) ||
    r.BP_Parcels !== pin ||
    r.PIN !== pin ||
    r.ACCOUNT !== r.BP_ParcelNumber1 ||
    r.ACCOUNT !== 'R' + pin.replace(' ', '0')
  )
    throw invalidSourceRecord;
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
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures,
    c = captures[0],
    req = c?.request,
    q = req?.multiValueQueryString;
  if (
    captures.length !== 1 ||
    c.name !== 'permit' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    q?.where?.length !== 1 ||
    Object.keys(q).length !== 5 ||
    q.outFields?.join() !== '*' ||
    q.returnGeometry?.join() !== 'true' ||
    q.outSR?.join() !== '4326' ||
    q.f?.join() !== 'json'
  )
    throw invalidSourceRecord;
  const { r, address } = read(JSON.parse(await readCapture('permit')), q.where[0]);
  const permit_number = r.BP_PermitNumber;
  if (permit_number !== input.captures.request_identifier) throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to });
  async function emit(name, value) {
    await writeJson(name, value);
    await link(name + '_has_source_http_request', name, 'source_http_request_permit');
  }
  await writeJson('source_http_request_permit', req);
  await link(
    'source_http_request_has_source_document',
    'source_http_request_permit',
    input.capture_documents.permit,
  );
  const key = 'property_improvement';
  const cls = clean(r.BP_Classficiation),
    desc = clean(r.BP_ProjectInfo),
    type = clean(r.BP_AppType);
  const solar = /SOLAR PANEL/.test(cls),
    sfr = /SINGLE FAMILY RESIDENCE/.test(cls + ' ' + type);
  const closed = r.BP_DateClosed == null ? null : dateOf(r.BP_DateClosed);
  const certification = r.CertifOfOccupIssueDate == null ? null : dateOf(r.CertifOfOccupIssueDate);
  // Certificate issuance and close dates do not establish a date of physical completion.
  const completed = certification && r.BP_Status === 'Closed';
  const received = r.BP_ReceivedDate == null ? null : dateOf(r.BP_ReceivedDate);
  const issued = dateOf(r.PermitIssuedDate);
  if (
    (received && received > issued) ||
    (closed && closed < issued) ||
    (certification && certification < issued)
  )
    throw Error('Conflicting permit dates');
  const status = completed
    ? 'Completed'
    : ({ Active: 'Permitted', Cancelled: 'Cancelled', Withdrawn: 'Cancelled', 'On Hold': 'OnHold' }[
        r.BP_Status
      ] ?? null);
  const category = solar
    ? 'Solar'
    : sfr
      ? 'ResidentialConstruction'
      : /MANUFACTURED HOME/.test(cls)
        ? 'MobileHomeRV'
        : /DEMOLITION/.test(cls)
          ? 'Demolition'
          : /POOL|SPA\b/.test(cls)
            ? 'PoolSpaInstallation'
            : /ROOF/.test(cls)
              ? 'Roofing'
              : /COMMERCIAL/.test(cls)
                ? 'CommercialConstruction'
                : 'GeneralBuilding';
  const action = /\bREPLACE(?:MENT)?\b/.test(desc)
    ? 'Replacement'
    : /\bADDITION\b/.test(desc)
      ? 'Addition'
      : /\bREPAIR\b/.test(desc)
        ? 'Repair'
        : /\bNEW\b/.test(desc)
          ? 'New'
          : null;
  const improvement = {
    permit_number,
    application_received_date: received,
    permit_issue_date: issued,
    permit_close_date: closed,
    improvement_type: category,
    improvement_action: action,
    improvement_status: status,
    completion_date: null,
    contractor_type: null,
  };
  const result = { Pass: 'Passed', Fail: 'Failed', Cancelled: 'Cancelled' }[r.Event_Result];
  // Result_Date records the outcome. Event_Date may be a different day.
  if (r.Event_Inspec && result) {
    const inspection = { permit_number, inspection_status: result };
    if (r.Result_Date != null) {
      inspection.completed_date = dateOf(r.Result_Date);
      if (inspection.completed_date < issued) throw Error('Inspection predates issue');
      if (r.Event_Inspec === 'Final' && result === 'Passed')
        improvement.final_inspection_date = inspection.completed_date;
    }
    await emit('inspection', inspection);
  }
  await emit(key, improvement);
  if (r.Event_Inspec && result) await link('property_improvement_has_inspection', key, 'inspection');
  await emit('normalized_address', address);
  await link('property_improvement_has_address', key, 'normalized_address');
  const parcel = { parcel_identifier: r.ACCOUNT };
  await emit('parcel', parcel);
  await link('parcel_has_property_improvement', 'parcel', key);
  const property = {
    ...parcel,
    property_legal_description_text: null,
    property_type: sfr ? 'SingleFamily' : 'LandParcel',
  };
  if (sfr || r.BP_SubType === 'Residential' || /ON RESIDENCE/.test(desc))
    property.property_usage_type = 'Residential';

  await emit('property', property);
  await link('property_has_property_improvement', 'property', key);
  const name = clean(r.BP_Contractor);
  if (
    name &&
    !placeholder.test(name) &&
    /\b(?:INC|LLC|CORP|LTD|SOLAR|CONSTRUCTION|EXCAVATION)\.?$/.test(name)
  ) {
    await emit('company', { name: r.BP_Contractor.trim(), sunbiz_document_number: null });
    await link('property_improvement_has_contractor', key, 'company');
  }
  const original_url =
    url +
    '?where=' +
    encodeURIComponent(q.where[0]).replace(/'/g, '%27') +
    '&outFields=%2A&returnGeometry=true&outSR=4326&f=json';
  await emit('file', {
    original_url,
    document_type: 'BuildingPermit',
    name: 'Canyon County ' + permit_number + ' ' + r.BP_Classficiation,
  });
  await link('property_improvement_has_file', key, 'file');
  if (completed && solar && /SOLAR/.test(desc)) {
    const utility = Object.fromEntries(
      'cooling_system_type heating_system_type public_utility_type sewer_type water_source_type plumbing_system_type plumbing_system_type_other_description electrical_panel_capacity electrical_wiring_type hvac_condensing_unit_present electrical_wiring_type_other_description solar_panel_type solar_panel_type_other_description smart_home_features smart_home_features_other_description hvac_unit_condition hvac_unit_issues'
        .split(' ')
        .map((k) => [k, null]),
    );
    utility.solar_panel_present = true;
    await emit('utility', utility);
    await link('property_improvement_has_utility', key, 'utility');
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
