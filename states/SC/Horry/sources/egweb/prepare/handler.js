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
    throw Error('Expected one issued permit row');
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
    throw Error('Missing, conflicting or unsupported address');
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
    throw Error('Conflicting location, street or unit');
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
async function request(tools, route, json) {
  const response = await tools.http.request({
    method: json ? 'POST' : 'GET',
    url: root + route,
    headers: json ? { ...tenant, 'content-type': 'application/json' } : tenant,
    ...(json ? { json } : {}),
  });
  if (response.status !== 200) throw Error('Permit HTTP ' + response.status);
  const data = response.json();
  if (!data.Success && !(data.StatusCode === 204 && data.Result === null))
    throw Error('Permit request failed for ' + route);
  return { response, result: data.Result };
}
export async function list({ from, to, params = {}, tools, ...extra }) {
  if (
    Object.keys(extra).length ||
    Object.keys(params).length ||
    !/^\d{4}-\d\d-\d\d$/.test(from) ||
    !/^\d{4}-\d\d-\d\d$/.test(to) ||
    from > to ||
    [from, to].some((x) => new Date(x).toISOString().slice(0, 10) !== x)
  )
    throw Error('Use issue dates only');
  const { result: criteria } = await request(tools, 'search/criteria');
  const rows = [],
    seen = new Set();
  let total = 0;
  for (
    let day = from;
    day <= to;
    day = new Date(Date.parse(day + 'T00:00:00Z') + 86400000)
      .toISOString()
      .slice(0, 10)
  ) {
    let count;
    for (let page = 1; ; page++) {
      const paging = {
        PageNumber: page,
        PageSize: 100,
        SortBy: 'PermitNumber.keyword',
        SortAscending: true,
      };
      const { result: r } = await request(tools, 'search/search', {
        ...criteria,
        ...paging,
        Keyword: '',
        ExactMatch: true,
        SearchModule: 2,
        FilterModule: 1,
        SearchMainAddress: false,
        PermitCriteria: {
          ...criteria.PermitCriteria,
          ...paging,
          PermitTypeId: 'none',
          PermitStatusId: 'none',
          IssueDateFrom: day + 'T00:00:00',
          IssueDateTo: day + 'T23:59:59.999',
        },
      });
      if (!r) {
        if (page > 1) throw Error('Missing permit page');
        break;
      }
      if (
        !Number.isInteger(r.TotalFound) ||
        r.TotalFound < 0 ||
        (page > 1 && r.TotalFound !== count) ||
        !Array.isArray(r.EntityResults)
      )
        throw Error('Unexpected permit count');
      count = r.TotalFound;
      if (page === 1) total += count;

      for (const item of r.EntityResults) {
        const { CaseId, CaseNumber, IssueDate, MainParcel } = item;
        if (
          IssueDate?.slice(0, 10) !== day ||
          !guid.test(CaseId) ||
          seen.has(CaseId.toLowerCase())
        )
          throw Error('Duplicate or invalid permit');
        seen.add(CaseId.toLowerCase());
        if (!isPermit(item)) continue;
        const row = { CaseId, CaseNumber, IssueDate, MainParcel };
        check(row);
        rows.push(row);
      }
      if (seen.size === total) break;
      if (!r.EntityResults.length || page >= r.TotalPages || seen.size > total)
        throw Error('Incomplete permit results');
    }
  }
  return {
    rows,
    portal_total: total,
    excluded_unidentified_or_out_of_scope: total - rows.length,
    listed_count: rows.length,
    truncated: false,
    gaps: [],
  };
}

export async function fetch({ input, params = {}, tools, ...extra }) {
  if (Object.keys(extra).length || Object.keys(params).length)
    throw Error('Only permit list rows accepted');
  check(input);

  const day = input.IssueDate.slice(0, 10);
  const { result: criteria } = await request(tools, 'search/criteria');
  const paging = {
    PageNumber: 1,
    PageSize: 100,
    SortBy: 'PermitNumber.keyword',
    SortAscending: true,
  };
  // The public permit record explicitly distinguishes Location Address from Mailing.
  const { response, result } = await request(tools, 'search/search', {
    ...criteria,
    ...paging,
    Keyword: '',
    ExactMatch: true,
    SearchModule: 2,
    FilterModule: 1,
    SearchMainAddress: false,
    PermitCriteria: {
      ...criteria.PermitCriteria,
      ...paging,
      PermitTypeId: 'none',
      PermitStatusId: 'none',
      PermitNumber: input.CaseNumber,
      IssueDateFrom: day + 'T00:00:00',
      IssueDateTo: day + 'T23:59:59.999',
    },
  });
  const item = result?.EntityResults?.[0];
  if (
    result?.TotalFound !== 1 ||
    result.EntityResults?.length !== 1 ||
    !isPermit(item) ||
    Object.keys(input).some((k) => input[k] !== item[k])
  )
    throw Error('Missing, duplicate or conflicting permit');
  location(item);
  await tools.capture.save('permit', response);
}
