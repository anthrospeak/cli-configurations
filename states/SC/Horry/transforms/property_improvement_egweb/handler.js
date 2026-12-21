const root =
  'https://egweb.horrycounty.org/EnerGov_prod/selfservice/api/energov/';
const tenant = {
  tenantId: '1',
  tenantName: 'Citizen Self Service - HORRY COUNTY SC',
  'Tyler-TenantUrl': 'horrycountyscenergovProd',
  'Tyler-Tenant-Culture': 'en-US',
};
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function check(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !==
      'CaseId,CaseNumber,IssueDate,MainParcel' ||
    typeof row.CaseId !== 'string' ||
    !guid.test(row.CaseId) ||
    typeof row.CaseNumber !== 'string' ||
    !/^[-A-Z0-9.]+ *$/i.test(row.CaseNumber) ||
    typeof row.MainParcel !== 'string' ||
    !/^(?!0{11}$)\d{11}$/.test(row.MainParcel) ||
    typeof row.IssueDate !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(row.IssueDate) ||
    !Number.isFinite(Date.parse(row.IssueDate + 'Z')) ||
    new Date(row.IssueDate + 'Z').toISOString().slice(0, 19) !==
      row.IssueDate.slice(0, 19)
  )
    throw invalidSourceRecord;
}

function isPermit(r) {
  return (
    r?.ModuleName === 2 &&
    /^(?:Residential|Commercial|Electrical|Plumbing|Mechanical|HVAC|Mobile Home|Pool \/ Spa) Permit\b/i.test(
      r.CaseType,
    ) &&
    !/change of ownership|de-title|administrative|registration/i.test(
      r.CaseType,
    ) &&
    typeof r.MainParcel === 'string' &&
    /^(?!0{11}$)\d{11}$/.test(r.MainParcel) &&
    r.Address?.AddressTypeName === 'Location Address' &&
    r.Address.IsMain === true
  );
}
const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
const invalid =
  /\b(?:REDACTED|UNASSIGNED|UNAVAILABLE|UNADDRESSED|UNNAMED|UNKNOWN|T B D|T\.B\.D|TEST|MISSING|NOT PROVIDED|ADDRESS|NO SITE|NOT KNOWN|NO STREET|UNLOCATED|NOT APPLICABLE|NOT SET|UNLISTED|N\.A|UNDETERMINED|UNDEFINED|UNK|VACANT|NO NAME|NOT ASSIGNED|NOT AVAILABLE|NO ADDRESS|TBD|UNDEVELOPED|NOT LISTED|TBA|NONE|N A|NA|NULL|MULTIPLE|VARIOUS|PENDING|NONAME|X+)\b/;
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
function address(number, pre, name, type, post, unit, city, zip, state = 'SC') {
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
    (!type && !/^(?:SC |US )?(?:HWY|HIGHWAY|ROUTE) \d+[A-Z]?$/.test(name)) ||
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
      /^(?:SC |US )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)?.[1] ?? null,
  };
}

function location(r) {
  const a = r.Address;
  if (
    !isPermit(r) ||
    a.CountryTypeName !== 'US' ||
    a.StateName !== 'SC' ||
    a.AddressProtected ||
    a.POBox ||
    a.Station ||
    a.RuralRoute ||
    a.CompSite ||
    a.ATTN ||
    a.AddressLine3 ||
    a.PreDirection ||
    a.PostDirection ||
    a.StreetTypeName ||
    !/^[1-9]\d*[A-Z]?$/.test(clean(a.AddressLine1)) ||
    !clean(a.City) ||
    !/^295\d\d(?:-\d{4})?$/.test(a.PostalCode)
  )
    throw Error('Expected an explicit Horry permit location');
  const parts = [a.AddressLine1, a.AddressLine2];
  const unit = clean(a.UnitOrSuite);
  const tail = [a.City, a.StateName, a.PostalCode];
  if (
    clean(a.FullAddress) !== clean([...parts, unit, ...tail].join(' ')) ||
    clean(r.AddressDisplay) !==
      clean([...parts, unit ? 'Unit: ' + unit : '', ...tail].join(' '))
  )
    throw invalidSourceRecord;
  const words = clean(a.AddressLine2).split(' ');
  const pre = words.length > 2 && direction.test(words[0]) ? words.shift() : '';
  const post =
    words.length > 2 && direction.test(words.at(-1)) ? words.pop() : '';
  const type = suffix(words.at(-1)) ? words.pop() : '';
  return {
    ...address(
      clean(a.AddressLine1),
      pre,
      words.join(' '),
      type,
      post,
      unit,
      clean(a.City),
      a.PostalCode,
      a.StateName,
    ),
    county_name: 'Horry',
  };
}

function day(value) {
  if (!value) return null;
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(value) ||
    new Date(value + 'Z').toISOString().slice(0, 19) !== value.slice(0, 19) ||
    value < '1901'
  )
    throw invalidSourceRecord;
  return value.slice(0, 10);
}
function classification(r) {
  const type = clean(r.CaseType),
    work = clean(r.CaseWorkclass),
    description = clean(r.Description);
  // A specific task in the work description can narrow a generic repair class.
  if (/^REPLACE (?:\d+ )?(?:WINDOWS?|DOORS?)$/.test(description))
    return {
      improvement_type: 'ExteriorOpeningsAndFinishes',
      improvement_action: 'Replacement',
    };
  const improvement_type = /FARM BUILDING/.test(work)
    ? 'GeneralBuilding'
    : /FIRE ALARM|FIRE SUPPRESSION/.test(type)
      ? 'FireProtectionSystem'
      : /ELECTRICAL/.test(type)
        ? 'Electrical'
        : /HVAC|MECHANICAL/.test(type)
          ? 'MechanicalHVAC'
          : /PLUMBING/.test(type)
            ? 'Plumbing'
            : /POOL/.test(type)
              ? 'PoolSpaInstallation'
              : /ROOF/.test(type)
                ? 'Roofing'
                : /MOBILE HOME/.test(type)
                  ? 'MobileHomeRV'
                  : /ADDITION/.test(type)
                    ? 'BuildingAddition'
                    : /RESIDENTIAL/.test(type)
                      ? 'ResidentialConstruction'
                      : /COMMERCIAL/.test(type)
                        ? 'CommercialConstruction'
                        : null;
  if (!improvement_type) throw Error('Unsupported permit type');
  const improvement_action = /\bADDITION\b/.test(work)
    ? 'Addition'
    : /\bALTERATION\b/.test(work)
      ? 'Alteration'
      : /\bREPAIR\b/.test(work)
        ? 'Repair'
        : /\bNEW\b/.test(work)
          ? 'New'
          : /\b(?:REPLACE|REPLACEMENT|REPLACING|CHANGE OUT)\b/.test(description)
            ? 'Replacement'
            : null;
  return { improvement_type, improvement_action };
}
async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const [c, ...more] = input.captures.captures;
  const req = c?.request,
    q = req?.json,
    criteria = q?.PermitCriteria;
  if (
    more.length ||
    c?.name !== 'permit' ||
    req?.method !== 'POST' ||
    req.url !== root + 'search/search' ||
    q?.SearchModule !== 2 ||
    q.FilterModule !== 1 ||
    q.ExactMatch !== true ||
    q.Keyword !== '' ||
    !criteria?.PermitNumber ||
    !input.capture_documents?.permit
  )
    throw invalidSourceRecord;
  const response = JSON.parse(await readCapture('permit'));
  const result = response.Result,
    r = result?.EntityResults?.[0];
  if (
    !response.Success ||
    result?.TotalFound !== 1 ||
    result.EntityResults?.length !== 1 ||
    !isPermit(r)
  )
    throw Error('Missing or ambiguous permit');
  const { CaseId, CaseNumber, IssueDate, MainParcel } = r;
  check({ CaseId, CaseNumber, IssueDate, MainParcel });
  const issued = day(IssueDate),
    applied = day(r.ApplyDate),
    closed = day(r.FinalDate),
    completed = day(r.CompleteDate);
  if (
    criteria.PermitNumber !== CaseNumber ||
    criteria.IssueDateFrom !== issued + 'T00:00:00' ||
    criteria.IssueDateTo !== issued + 'T23:59:59.999' ||
    (applied && applied > issued) ||
    (closed && closed < issued) ||
    (completed && completed < issued)
  )
    throw Error('Conflicting permit or dates');
  const site = location(r);
  const status =
    {
      COMPLETED: 'Completed',
      COMPLETE: 'Completed',
      ISSUED: 'Permitted',
      ACTIVE: 'Permitted',
      CANCELLED: 'Cancelled',
      'ON HOLD': 'OnHold',
    }[clean(r.CaseStatus)] || null;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to });
  const source = 'source_http_request';
  // Restore public routing headers omitted from the CLI's capture manifest.
  await writeJson(source, { ...req, headers: { ...req.headers, ...tenant } });
  await link(
    'source_http_request_has_source_document',
    source,
    input.capture_documents.permit,
  );
  async function emit(type, data) {
    await writeJson(type, data);
    await link(type + '_has_source_http_request', type, source);
  }
  const improvement = 'property_improvement';
  await emit(improvement, {
    permit_number: CaseNumber,
    permit_issue_date: issued,
    application_received_date: applied,
    permit_close_date: closed,
    completion_date: completed,
    improvement_status: status,
    contractor_type: null,
    ...classification(r),
  });
  await emit('normalized_address', site);
  await link(
    'property_improvement_has_address',
    improvement,
    'normalized_address',
  );
  await emit('parcel', { parcel_identifier: MainParcel });
  await link('parcel_has_property_improvement', 'parcel', improvement);
  await emit('property', {
    parcel_identifier: MainParcel,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  });
  await link('property_has_property_improvement', 'property', improvement);
  await emit('file', {
    document_type: 'BuildingPermit',
    name: CaseNumber + ' ' + r.CaseType,
    original_url:
      'https://egweb.horrycounty.org/EnerGov_prod/selfservice#/permit/' +
      CaseId,
  });
  await link('property_improvement_has_file', improvement, 'file');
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
