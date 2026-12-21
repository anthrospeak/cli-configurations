const root = 'https://eplcss.cottagegrovemn.gov/energov_prod/selfservice/api/energov/';
const tenant = {
  tenantId: '1',
  'Tyler-TenantUrl': 'home',
  'Tyler-Tenant-Culture': 'en-US',
};
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ');
const upper = (s) => clean(s).toUpperCase();
const title = (s) => s.toLowerCase().replace(/(^|[-' ])[a-z]/g, (v) => v.toUpperCase());
// EnerGov detail uses UTC. Cottage Grove observes US Central time.
function localDay(value) {
  if (!value) return null;
  const t = Date.parse(value);
  const y = +value.slice(0, 4);
  if (
    !Number.isFinite(t) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) ||
    new Date(t).toISOString().slice(0, 19) !== value.slice(0, 19) ||
    y < 2007
  )
    throw invalidSourceRecord;
  return new Date(t - localOffset(t) * 3600000).toISOString().slice(0, 10);
}
function localOffset(t) {
  const y = new Date(t).getUTCFullYear();
  const sunday = (m, d, h) =>
    Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h);
  const hours = t >= sunday(2, 8, 8) && t < sunday(10, 1, 7) ? 5 : 6;
  return hours;
}
const directions = {
  NORTH: 'N',
  SOUTH: 'S',
  EAST: 'E',
  WEST: 'W',
  NORTHEAST: 'NE',
  NORTHWEST: 'NW',
  SOUTHEAST: 'SE',
  SOUTHWEST: 'SW',
};
function direction(value) {
  const key = upper(value);
  if (!key) return null;
  if (Object.values(directions).includes(key)) return key;
  if (!Object.hasOwn(directions, key)) throw Error('Unrecognized direction');
  return directions[key];
}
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
  BEACH: 'Bch',
  LANDING: 'Ldg',
};
function suffix(v) {
  const key = upper(v);
  if (!key) return null;
  const value = suffixes[key] || Object.values(suffixes).find((x) => x.toUpperCase() === key);
  if (!value) throw Error('Unrecognized street type');
  return value;
}

function permitSite(r) {
  const a = r.MainAddressInfo;
  if (
    !a ||
    !clean(r.MainAddress) ||
    (clean(a.Country) && !['UNITED STATES', 'US', 'USA'].includes(upper(a.Country))) ||
    a.IsDeleted === true ||
    a.AddressProtected !== false ||
    a.AddressType !== 'Location' ||
    upper(a.City) !== 'COTTAGE GROVE' ||
    upper(a.State) !== 'MN' ||
    (clean(a.County) && !/^WASHINGTON( COUNTY)?$/.test(upper(a.County))) ||
    [
      'GeneralDelivery',
      'POBox',
      'Station',
      'CompSite',
      'RuralRoute',
      'Range',
      'AddressLine3',
      'ATTN',
    ].some((k) => a[k]) ||
    !['UnitOrSuite', 'StreetType', 'PreDirection', 'PostDirection'].every((k) =>
      Object.hasOwn(a, k),
    ) ||
    !/^[1-9]\d*$/.test(clean(a.AddressLine1))
  )
    throw invalidSourceRecord;
  const street = upper(a.AddressLine2);
  const unit = upper(a.UnitOrSuite);
  const placeholder =
    /\b(?:UNKNOWN|NONE|NULL|UNASSIGNED|TBD|UNNAMED|UNAVAILABLE|VARIOUS|MULTIPLE|UNADDRESSED|VACANT|NOT ASSIGNED|NO ADDRESS|NO SITUS|NO VALUE|N A|NA|UNK|PENDING|TBA|BOX|LOT|TRACT|UNDEFINED|TEST|INVALID|NOT AVAILABLE|NO STREET|NOT APPLICABLE|UNIT|APT|STE|BLDG|SUITE|AND|OR)\b/;
  if (
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    placeholder.test(street) ||
    (unit && (!/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || placeholder.test(unit)))
  )
    throw invalidSourceRecord;
  const label = [
    a.AddressLine1,
    a.PreDirection,
    street,
    a.StreetType,
    a.PostDirection,
    unit ? 'Unit/Suite: ' + unit : '',
    a.City,
    a.State,
    a.PostalCode,
  ].join(' ');
  if (upper(r.MainAddress.replace(/,/g, '')) !== upper(label))
    throw Error('Conflicting permit address');
  const zip = /^(55\d{3})(?:-?(\d{4}))?$/.exec(clean(a.PostalCode));
  if (clean(a.PostalCode) && !zip) throw Error('Bad ZIP');
  return {
    country_code: 'US',
    state_code: upper(a.State),
    city_name: upper(a.City),
    ...(clean(a.County) ? { county_name: 'Washington' } : {}),
    postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null,
    street_number: clean(a.AddressLine1),
    street_name: street,
    street_suffix_type: suffix(a.StreetType),
    street_pre_directional_text: direction(a.PreDirection),
    street_post_directional_text: direction(a.PostDirection),
    unit_identifier: unit || null,
    route_number: null,
  };
}
function classification(r) {
  const type = upper(r.PermitType),
    work = upper(r.WorkClassName),
    desc = upper(r.Description);
  if (
    /MISCELLANEOUS APPLICATIONS|CODE VIOLATION|CERTIFICATE OF OCCUPANCY|LICENSE|REGISTRATION|APPEAL|ADMINISTRATIVE|ZONING VERIFICATION/.test(
      type,
    )
  )
    throw Error('Administrative case');
  const improvement_type = [
    [/DEMOLITION/, 'Demolition'],
    [/PLUMBING/, 'Plumbing'],
    [/MECHANICAL|HVAC/, 'MechanicalHVAC'],
    [/ELECTRICAL/, 'Electrical'],
    [/ROOF/, 'Roofing'],
    [/FENCE/, 'Fencing'],
    [/WINDOW|SIDING/, 'ExteriorOpeningsAndFinishes'],
    [/FIRE ALARM|FIRE SPRINKLER|FIRE SUPPRESSION/, 'FireProtectionSystem'],
    [/IRRIGATION/, 'LandscapeIrrigation'],
    [/SOLAR/, 'Solar'],
    [/POOL/, 'PoolSpaInstallation'],
    [/COMMERCIAL/, 'CommercialConstruction'],
    [/RESIDENTIAL/, 'ResidentialConstruction'],
    [/BUILDING|DECK/, 'GeneralBuilding'],
  ].find(([pattern]) => pattern.test(type + ' ' + work))?.[1];
  if (!improvement_type) throw Error('Unsupported permit type');
  const improvement_action =
    improvement_type === 'Demolition'
      ? 'Remove'
      : /NEW CONSTRUCTION/.test(type + ' ' + work)
        ? 'New'
        : /\b(?:REPLACE|REPLACEMENT|REPLACING|REROOF|RE-ROOF|CHANGE OUT)\b/.test(
              type + ' ' + work + ' ' + desc,
            )
          ? 'Replacement'
          : /\bREPAIR\b/.test(type + ' ' + work + ' ' + desc)
            ? 'Repair'
            : /\bADDITION\b/.test(work)
              ? 'Addition'
              : /REMODEL|ALTERATION/.test(work)
                ? 'Alteration'
                : null;
  return { improvement_type, improvement_action };
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to });
  async function emit(type, name, value, source = 'permit') {
    await writeJson(name, value);
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source);
  }
  const detail = input.captures.captures.find((c) => c.name.startsWith('permit-'))?.name;
  if (!detail) throw Error('Missing permit');
  const data = {};
  let id;
  for (const [name, route] of [
    ['permit', 'permits/permitdetail'],
    ['fees', 'entity/fees/search/summary'],
    ['contacts', 'entity/contacts/search/search'],
    ['inspections', 'entity/inspections/search/search'],
  ]) {
    const sourceName = name === 'permit' ? detail : name;
    const request = input.captures.captures.find((c) => c.name === sourceName)?.request;
    const payload = JSON.parse(await readCapture(sourceName));
    const key = request?.json?.EntityId;
    const paged = name === 'inspections' || name === 'contacts';
    if (
      paged &&
      (request?.json?.PageNumber !== 1 || request.json.PageSize !== 50 || payload.PageCount > 1)
    )
      throw Error('Unexpected page or truncated table');
    if (
      request?.url !== root + route ||
      request.method !== 'POST' ||
      request.json?.ModuleId !== 1 ||
      Object.keys(request.json).length !== (paged ? 6 : 2) ||
      !guid.test(key) ||
      (id && id !== key)
    )
      throw invalidSourceRecord;
    id = key;
    if (
      payload.Success !== true &&
      !(name !== 'permit' && payload.StatusCode === 204 && payload.Result === null)
    )
      throw invalidSourceRecord;
    data[name] = payload.Result ?? [];
    if (
      ['contacts', 'inspections'].includes(name) &&
      (!Array.isArray(data[name]) ||
        (name === 'contacts'
          ? data[name].length !== (payload.TotalFound ?? 0)
          : data[name].filter((x) => x.InspectionId).length !== (payload.TotalFound ?? 0)) ||
        data[name].some(
          (row) => row.ModuleId !== 1 || row.EntityId?.toLowerCase() !== id.toLowerCase(),
        ))
    )
      throw invalidSourceRecord;
    // CLI 2.7 omits public tenant routing headers from the manifest. Replay requires them.
    const source = 'source_http_request_' + name;
    await writeJson(source, {
      ...request,
      headers: { ...request.headers, ...tenant },
    });
    const doc = input.capture_documents?.[sourceName];
    if (!doc) throw Error('Missing embedded document');
    await link('source_http_request_has_source_document', source, doc);
  }
  const { permit: r, contacts } = data;
  if (
    r.PermitId?.toLowerCase() !== id.toLowerCase() ||
    r.Issued !== true ||
    r.IsLoggedIn !== false ||
    !/^[-A-Z0-9.]+ *$/i.test(r.PermitNumber || '') ||
    !clean(r.PermitType) ||
    !r.IssueDate
  )
    throw invalidSourceRecord;
  if (input.captures.captures.length !== 4) throw invalidSourceRecord;
  const { TotalFee, TotalPaidFee, TotalUnpaidFee } = data.fees;
  if (
    ![TotalFee, TotalPaidFee, TotalUnpaidFee].every(Number.isFinite) ||
    TotalFee < 0 ||
    Math.round(TotalFee * 100) !== Math.round((TotalPaidFee + TotalUnpaidFee) * 100)
  )
    throw Error('Missing or conflicting permit fees');

  const time = Date.parse(r.IssueDate);
  if (
    detail !==
    'permit-' +
      id.toLowerCase() +
      '-' +
      r.PermitNumber.trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-') +
      '-' +
      (time - localOffset(time) * 3600000)
  )
    throw invalidSourceRecord;
  const site = permitSite(r);
  const pins = [r.MainParcelNumber, r.MainAddressInfo.ParcelNumber].filter(clean);
  if (
    pins.some((x) => typeof x !== 'string' || !/^(?!0{13})\d{13}$/.test(clean(x))) ||
    new Set(pins.map(clean)).size > 1
  )
    throw Error('Conflicting permit PIN');
  const pin = clean(pins[0]);
  const issued = localDay(r.IssueDate);
  const applied = localDay(r.ApplyDate);
  const closed = localDay(r.FinalizeDate);
  if ((applied && applied > issued) || (closed && closed < issued))
    throw Error('Conflicting permit dates');
  const contractors = new Map();
  let trade = false;
  for (const row of contacts) {
    if (!/\bcontractor$/i.test(clean(row.ContactTypeName)) || !clean(row.GlobalEntityName))
      continue;
    if (/^(HVAC|Electrical|Plumbing|Mechanical) Contractor$/i.test(clean(row.ContactTypeName)))
      trade = true;
    const key = row.GlobalEntityId;
    const old = contractors.get(key);
    if (
      !key ||
      (old &&
        ['FirstName', 'LastName', 'GlobalEntityName'].some((k) => upper(old[k]) !== upper(row[k])))
    )
      throw invalidSourceRecord;
    contractors.set(key, row);
  }
  const improvement = 'property_improvement';
  const inspections = [];
  for (const x of data.inspections) {
    if ([x.IsCancelledFlag, x.IsSuccessFlag, x.IsFailureFlag].filter(Boolean).length > 1)
      throw Error('Contradictory inspection outcome');
    if (x.EntityNumber !== r.PermitNumber || upper(x.Address) !== upper(r.MainAddress))
      throw invalidSourceRecord;
    if (
      !x.InspectionId &&
      !x.InspectionNumber &&
      !x.ActualDate &&
      !x.RequestedDate &&
      !x.ScheduledStartDate
    )
      continue;
    const v = { permit_number: r.PermitNumber };
    if (x.InspectionNumber) v.inspection_number = x.InspectionNumber;
    if (x.RequestedDate) v.requested_date = localDay(x.RequestedDate);
    if (x.ScheduledStartDate) v.scheduled_date = localDay(x.ScheduledStartDate);
    if (x.ActualDate) {
      v.completed_date = localDay(x.ActualDate);
      const t = Date.parse(x.ActualDate);
      const offset = localOffset(t);
      v.completed_time = new Date(t - offset * 3600000).toISOString().slice(11, 23);
    }
    v.inspection_status = x.IsCancelledFlag
      ? 'Cancelled'
      : x.IsSuccessFlag
        ? 'Passed'
        : x.IsFailureFlag
          ? 'Failed'
          : {
              PASSED: 'Passed',
              FAILED: 'Failed',
              SCHEDULED: 'Scheduled',
              PENDING: 'Pending',
              CANCELLED: 'Cancelled',
            }[upper(x.InspectionStatus)] || null;
    inspections.push({ v, final: /^FINAL BUILDING$/i.test(x.InspectionType) });
  }
  const finals = inspections
    .filter((x) => x.final && x.v.completed_date && x.v.inspection_status === 'Passed')
    .map((x) => x.v.completed_date)
    .sort();

  const status =
    {
      COMPLETE: 'Completed',
      COMPLETED: 'Completed',
      ISSUED: 'Permitted',
      'CERTIFICATE ISSUED': 'Permitted',
      CANCELLED: 'Cancelled',
      'ON HOLD': 'OnHold',
    }[upper(r.PermitStatus)] || null;
  await emit(improvement, improvement, {
    permit_number: clean(r.PermitNumber),
    fee: TotalFee,
    ...(finals.length ? { final_inspection_date: finals.at(-1) } : {}),
    permit_issue_date: issued,
    ...(applied ? { application_received_date: applied } : {}),
    ...(closed ? { permit_close_date: closed } : {}),
    ...classification(r),
    improvement_status: status,
    contractor_type:
      trade &&
      [...contractors.values()].some((x) => upper(x.ContactTypeName) === 'GENERAL CONTRACTOR')
        ? null
        : trade
          ? 'Specialist'
          : [...contractors.values()].some((x) => upper(x.ContactTypeName) === 'GENERAL CONTRACTOR')
            ? 'GeneralContractor'
            : null,
    completion_date: null,
  });
  await link(
    'property_improvement_has_source_http_request',
    improvement,
    'source_http_request_fees',
  );
  if (contractors.size)
    await link(
      'property_improvement_has_source_http_request',
      improvement,
      'source_http_request_contacts',
    );
  for (const [i, x] of inspections.entries()) {
    const key = 'inspection_' + i;
    await emit('inspection', key, x.v, 'inspections');
    await link('property_improvement_has_inspection', improvement, key);
  }
  if (finals.length)
    await link(
      'property_improvement_has_source_http_request',
      improvement,
      'source_http_request_inspections',
    );
  await emit('normalized_address', 'normalized_address', site);
  await link('property_improvement_has_address', improvement, 'normalized_address');
  if (pin) {
    await emit('parcel', 'parcel', { parcel_identifier: pin });
    await link('parcel_has_property_improvement', 'parcel', improvement);
    await emit('property', 'property', {
      parcel_identifier: pin,
      property_type: 'LandParcel',
      property_legal_description_text: null,
    });
    await link('property_has_property_improvement', 'property', improvement);
  }
  await emit('file', 'file', {
    document_type: 'BuildingPermit',
    name: clean(r.PermitNumber) + ' ' + r.PermitType,
    original_url:
      'https://eplcss.cottagegrovemn.gov/energov_prod/selfservice#/permit/' + r.PermitId,
  });
  await link('property_improvement_has_file', improvement, 'file');
  for (const [i, row] of [...contractors.values()].entries()) {
    const company = 'company_' + i;
    await emit(
      'company',
      company,
      { name: clean(row.GlobalEntityName), sunbiz_document_number: null },
      'contacts',
    );
    await link('property_improvement_has_contractor', improvement, company);
    if (
      [row.FirstName, row.LastName].every((s) => /^[A-Za-z]+(?:[-'][A-Za-z]+)*$/.test(clean(s)))
    ) {
      const person = 'person_' + i;
      await emit(
        'person',
        person,
        {
          first_name: title(clean(row.FirstName)),
          last_name: title(clean(row.LastName)),
          middle_name: null,
          prefix_name: null,
          suffix_name: null,
          birth_date: null,
          us_citizenship_status: null,
          veteran_status: null,
        },
        'contacts',
      );
      await link('contractor_has_person', company, person);
    }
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
