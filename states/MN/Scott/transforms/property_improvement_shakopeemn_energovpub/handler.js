const root = 'https://shakopeemn-energovpub.tylerhost.net/apps/selfservice/api/energov/';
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
// EnerGov detail uses UTC. Scott County observes US Central time.
function localDay(value) {
  if (!value) return null;
  const t = Date.parse(value);
  const y = +value.slice(0, 4);
  if (!Number.isFinite(t) || !/Z$/.test(value) || y < 2007)
    throw Error('Unsupported permit timestamp');
  const sunday = (m, d, h) =>
    Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h);
  const hours = t >= sunday(2, 8, 8) && t < sunday(10, 1, 7) ? 5 : 6;
  return new Date(t - hours * 3600000).toISOString().slice(0, 10);
}

const placeholder =
  /\b(?:UNNAMED|MISSING|UNKNOWN|NONE|N A|N\/A|TBD|UNASSIGNED|UNAVAILABLE|NO NAME|NONAME|NO STREET|VACANT|BOX|LOT|NULL|TEST|UNADDRESSED|REDACTED|PENDING|NO ADDRESS|VARIOUS|MULTIPLE|NOT AVAILABLE)\b/;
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
function city(value) {
  const name = upper(value).replace(/\./g, '');
  if (!name) return null;
  if (!/^[A-Z][A-Z '-]+$/.test(name) || placeholder.test(name)) throw Error('Invalid community');
  return name;
}

function permitSite(r) {
  const a = r.MainAddressInfo;
  if (
    !a ||
    !Object.hasOwn(a, 'UnitOrSuite') ||
    !Object.hasOwn(a, 'StreetType') ||
    !Object.hasOwn(a, 'PostDirection') ||
    !Object.hasOwn(a, 'PreDirection') ||
    a.AddressProtected !== false ||
    a.AddressType !== 'Location' ||
    a.CountryType !== 0 ||
    [a.POBox, a.RuralRoute, a.AddressLine3, a.CompSite, a.Station].some(clean) ||
    a.GeneralDelivery ||
    a.State !== 'MN' ||
    upper(a.City) !== 'SHAKOPEE' ||
    (a.County && upper(a.County) !== 'SCOTT') ||
    !/^55379(?:-\d{4})?$/.test(clean(a.PostalCode))
  )
    throw invalidSourceRecord;
  const unit = upper(a.UnitOrSuite);
  const num = clean(a.AddressLine1),
    name = upper(a.AddressLine2);
  if (
    !/^[1-9]\d{0,5}$/.test(num) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    placeholder.test(name) ||
    /\b(?:APT|STE|UNIT|SUITE|AND|APARTMENT|BLDG|N|S|W|E|NW|SW|NE|SE)\b/.test(name) ||
    (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || placeholder.test(unit)))
  )
    throw invalidSourceRecord;
  const line = [
    num,
    a.PreDirection,
    name,
    a.StreetType,
    a.PostDirection,
    unit ? 'Unit/Suite: ' + unit : '',
    a.City + ',',
    a.State,
    a.PostalCode,
  ]
    .filter(clean)
    .join(' ');
  if (upper(line) !== upper(r.MainAddress)) throw Error('Conflicting permit site');
  const [postal_code, plus] = clean(a.PostalCode).split('-');
  return {
    street_number: num,
    street_name: name,
    street_pre_directional_text: direction(a.PreDirection),
    street_post_directional_text: direction(a.PostDirection),
    street_suffix_type: suffix(a.StreetType),
    unit_identifier: unit || null,
    city_name: city(a.City),
    state_code: a.State,
    country_code: 'US',
    county_name: 'Scott',
    postal_code,
    plus_four_postal_code: plus || null,
    route_number: null,
  };
}
function classification(r) {
  const type = upper(r.PermitType),
    work = upper(r.WorkClassName),
    desc = upper(r.Description);
  const improvement_type = /^ELECTRICAL/.test(type)
    ? 'Electrical'
    : /^PLUMBING/.test(type)
      ? 'Plumbing'
      : /^MECHANICAL/.test(type)
        ? 'MechanicalHVAC'
        : /^SEWER\/WATER/.test(type)
          ? 'UtilitiesConnection'
          : /RIGHT OF WAY/.test(type)
            ? 'RightOfWayPermit'
            : /FENCE/.test(work)
              ? 'Fencing'
              : /ROOF/.test(work)
                ? 'Roofing'
                : /WINDOW|ENTRY DOOR/.test(work)
                  ? 'ExteriorOpeningsAndFinishes'
                  : /POOL/.test(work)
                    ? 'PoolSpaInstallation'
                    : /DEMOLITION/.test(work)
                      ? 'Demolition'
                      : /^BUILDING \(RESIDENTIAL\)/.test(type)
                        ? 'ResidentialConstruction'
                        : /^BUILDING \(COMMERCIAL\)/.test(type)
                          ? 'CommercialConstruction'
                          : null;
  const improvement_action =
    /\b(REPLACE|REPLACING|REPLACEMENT|CHANGEOUT)\b/.test(desc) ||
    (/REPLACEMENT/.test(work) && !/NEW/.test(work))
      ? 'Replacement'
      : /\bREPAIRS?\b/.test(desc)
        ? 'Repair'
        : /REMODEL|EXISTING ALTERATIONS|BASEMENT FINISH/.test(work)
          ? 'Alteration'
          : /^ADDITION/.test(work)
            ? 'Addition'
            : /^NEW\b/.test(work)
              ? 'New'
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
  const data = {};
  let id;
  for (const [name, route] of [
    ['permit', 'permits/permitdetail'],
    ['contacts', 'entity/contacts/search/search'],
  ]) {
    const request = input.captures.captures.find((c) => c.name === name)?.request;
    const payload = JSON.parse(await readCapture(name));
    const key = request?.json?.EntityId;
    const expected = { EntityId: key, ModuleId: 1 };
    if (name === 'contacts')
      Object.assign(expected, {
        PageNumber: 1,
        PageSize: 50,
        SortField: '',
        IsSortedInAscendingOrder: true,
      });
    if (
      request?.url !== root + route ||
      request.method !== 'POST' ||
      Object.keys(request.json || {}).length !== Object.keys(expected).length ||
      Object.keys(expected).some((k) => expected[k] !== request.json[k]) ||
      !guid.test(key) ||
      (id && id !== key)
    )
      throw invalidSourceRecord;
    id = key;
    if (
      !payload.Success &&
      !(name !== 'permit' && payload.StatusCode === 204 && payload.Result === null)
    )
      throw invalidSourceRecord;
    data[name] = payload.Result ?? [];
    if (
      name === 'contacts' &&
      (!Array.isArray(data[name]) ||
        data[name].length !== (payload.TotalFound ?? 0) ||
        data[name].some(
          (row) => row.ModuleId !== 1 || row.EntityId?.toLowerCase() !== id.toLowerCase(),
        ))
    )
      throw invalidSourceRecord;
    // CLI 2.7 omits public tenant routing headers from the manifest. Replay requires them.
    const source = 'source_http_request_' + name;
    await writeJson(source, { ...request, headers: { ...request.headers, ...tenant } });
    const doc = input.capture_documents?.[name];
    if (!doc) throw Error('Missing permit evidence');
    await link('source_http_request_has_source_document', source, doc);
  }
  const { permit: r, contacts } = data;
  if (
    r.PermitId?.toLowerCase() !== id.toLowerCase() ||
    !r.Issued ||
    /certificate of occupancy/i.test(r.PermitType) ||
    !/^[-A-Z0-9.]+$/i.test(r.PermitNumber || '') ||
    !r.IssueDate
  )
    throw invalidSourceRecord;
  if (input.captures.captures.length !== 2) throw invalidSourceRecord;
  const site = permitSite(r);
  const pin = clean(r.MainParcelNumber || r.MainAddressInfo.ParcelNumber);
  if (
    pin &&
    (!/^27\d{7}$/.test(pin) ||
      (r.MainAddressInfo.ParcelNumber && clean(r.MainAddressInfo.ParcelNumber) !== pin))
  )
    throw invalidSourceRecord;
  const issued = localDay(r.IssueDate);
  const applied = localDay(r.ApplyDate);
  const closed = localDay(r.FinalizeDate);
  if ((closed && closed < issued) || (applied && applied > issued))
    throw Error('Conflicting permit dates');
  const contractors = new Map();
  const ownerBuilder = contacts.some((row) => upper(row.ContactTypeName) === 'OWNER/BUILDER');

  let trade = false;
  for (const row of contacts) {
    if (!/\bcontractor$/i.test(clean(row.ContactTypeName)) || !clean(row.GlobalEntityName))
      continue;
    if (/^(HVAC|Electrical|Plumbing|Mechanical) Contractor$/i.test(clean(row.ContactTypeName)))
      trade = true;
    if (placeholder.test(upper(row.GlobalEntityName))) continue;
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
    permit_number: r.PermitNumber,
    permit_issue_date: issued,
    ...(applied && applied <= issued ? { application_received_date: applied } : {}),
    ...(closed && closed >= issued ? { permit_close_date: closed } : {}),
    ...classification(r),
    improvement_status: status,
    is_owner_builder: ownerBuilder ? true : null,
    contractor_type: trade ? 'Specialist' : ownerBuilder ? 'DIY' : null,
    completion_date: null,
  });
  if (trade || ownerBuilder)
    await link(
      'property_improvement_has_source_http_request',
      improvement,
      'source_http_request_contacts',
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
    name: r.PermitNumber + ' ' + r.PermitType,
    original_url:
      'https://shakopeemn-energovpub.tylerhost.net/apps/selfservice#/permit/' + r.PermitId,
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
    // Portal roles and shared licensing desks are not individual names.
    if (
      [row.FirstName, row.LastName].some(
        (s) =>
          placeholder.test(upper(s)) ||
          /\b(?:CONTRACTOR|LICENSES?|PERMITS?|OFFICE|DEPARTMENT|TEAM|ADMIN|STAFF|OWNER|SERVICE|CONTACT|INSPECTIONS?)\b/.test(
            upper(s),
          ),
      )
    )
      continue;
    const last = clean(row.LastName);
    const suffix = /,? +(JR|SR|II|III|IV)\.?$/i.exec(last);
    const surname = suffix ? last.slice(0, suffix.index) : last;
    if ([row.FirstName, surname].every((s) => /^[A-Za-z]+(?:[-'][A-Za-z]+)*$/.test(clean(s)))) {
      const person = 'person_' + i;
      await emit(
        'person',
        person,
        {
          first_name: title(clean(row.FirstName)),
          last_name: title(surname),
          middle_name: null,
          prefix_name: null,
          suffix_name: suffix
            ? { JR: 'Jr.', SR: 'Sr.' }[upper(suffix[1])] || upper(suffix[1])
            : null,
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
