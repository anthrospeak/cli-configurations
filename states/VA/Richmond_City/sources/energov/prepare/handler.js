const root =
  'https://energov.richmondgov.com/energov_prod/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  tenantName: 'EnerGov_Prod',
  'Tyler-TenantUrl': 'Home',
  'Tyler-Tenant-Culture': 'en-US',
}
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
function check(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !==
      'CaseId,CaseNumber,IssueDate,MainParcel' ||
    typeof row.MainParcel !== 'string' ||
    !/^(?:\d{7}_)?[CEWNS](?!0{10}$)\d{10}$/.test(row.MainParcel) ||
    typeof row.CaseId !== 'string' ||
    !guid.test(row.CaseId) ||
    typeof row.CaseNumber !== 'string' ||
    !/^[A-Z0-9]+(?: *- *[A-Z0-9.]+)+$/i.test(row.CaseNumber) ||
    typeof row.IssueDate !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(row.IssueDate) ||
    !Number.isFinite(Date.parse(row.IssueDate + 'Z')) ||
    new Date(row.IssueDate + 'Z').toISOString().slice(0, 19) !==
      row.IssueDate.slice(0, 19)
  )
    throw Error('Expected one issued permit row')
}
const clean = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (s) => clean(s).toUpperCase()
const title = (s) =>
  s.toLowerCase().replace(/(^|[-' ])[a-z]/g, (v) => v.toUpperCase())
// Richmond's site key combines a seven-digit address ID and the city PIN.
function parcel(r) {
  const full = clean(r.MainParcelNumber)
  const match = /^(?:\d{7}_)?([CEWNS](?!0{10}$)\d{10})$/.exec(full)
  const other = clean(r.MainAddressInfo?.ParcelNumber)
  if (!match || (other && other !== full && other !== match[1]))
    throw Error('Missing or conflicting site PIN')
  return match[1]
}

function isWork(number) {
  return /^(?:BLD[CR]|DEMO|ELE[CR]|FIR[CR]|GAS[CR]|MEC[CR]|PLB[CR]|SIGN|WS[CR])-\d+-\d{4}$/.test(
    number,
  )
}
function address(r) {
  const a = r.MainAddressInfo
  const norm = (s) => upper(s).replace(/,/g, '').replace(/\s+/g, ' ')
  // The first line can include an exact copy of the structured road.
  const first = upper(a?.AddressLine1).split(' ')
  const number = first.shift()
  const unit = upper(a?.UnitOrSuite).replace(
    /^(?:APT |UNIT |SUITE |STE |# ?)/,
    '',
  )
  if (upper(a?.UnitOrSuite) && !unit) throw Error('Missing unit identifier')
  const road = [
    a?.PreDirection,
    a?.AddressLine2,
    a?.StreetType,
    a?.PostDirection,
  ]
    .map(upper)
    .filter(Boolean)
    .join(' ')
  if (
    !a ||
    (first.length && first.join(' ') !== road) ||
    /^9{5,}$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(upper(a.AddressLine2)) ||
    !/^[A-Z]{2,6}$/.test(upper(a.StreetType)) ||
    /^(0+|NA|UNKNOWN|NULL|TBD|NONE)$/.test(unit) ||
    /\b(?:PO BOX|P O BOX|NO STREET|NO NAME|VARIOUS|NOT AVAILABLE|TEST|REDACTED|NA|MULTIPLE)\b/.test(
      road,
    ) ||
    /^(?:N A|TBA|NIL|UNK|UNKNOWN|TBD|UNASSIGNED|MISSING|NOT APPLICABLE|UNAVAILABLE|NONE|NULL|X+|0+|APT|UNIT|STE|SUITE)$/.test(
      unit,
    ) ||
    /\b(?:UNADDRESSED|MISSING|UNNAMED|UNDEFINED|NO SITUS|UNLOCATED|TBA|N A|PENDING|NOT ASSIGNED|NOT PROVIDED|N A|X+)\b/.test(
      road,
    ) ||
    a.AddressProtected ||
    (clean(a.Country) && !/^US(A)?$/.test(upper(a.Country))) ||
    upper(a.AddressType) !== 'SITE ADDRESS' ||
    clean(a.POBox) ||
    clean(a.RuralRoute) ||
    clean(a.AddressLine3) ||
    !/^([1-9]\d*[A-Z]?)$/.test(number) ||
    !/[A-Z]/.test(upper(a.AddressLine2)) ||
    !/^[A-Z][A-Z .'-]*$/.test(upper(a.City)) ||
    /\b(?:APT|UNIT|SUITE|STE)\b|#/.test(upper(a.AddressLine2)) ||
    !/^(?:N|S|E|W|NE|NW|SE|SW)?$/.test(upper(a.PreDirection)) ||
    !/^(?:N|S|E|W|NE|NW|SE|SW)?$/.test(upper(a.PostDirection)) ||
    (clean(a.UnitOrSuite) && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    (clean(a.County) && !/^RICHMOND(?: CITY)?$/.test(upper(a.County))) ||
    !/^([A-Z]{1,3})-[1-9]$/.test(clean(r.DistrictName)) ||
    a.GeneralDelivery ||
    /\b(?:UNK|NULL|NONE|UNKNOWN|TBD|UNINCORPORATED|UNASSIGNED)\b/.test(
      upper(a.City),
    ) ||
    upper(a.State) !== 'VA' ||
    upper(a.City) !== 'RICHMOND' ||
    !/^23(?:173|2(?:19|2[0-7]|30|31|34|35))(?:-\d{4})?$/.test(
      clean(a.PostalCode),
    ) ||
    /\b(UNK|UNKNOWN|VACANT|UNASSIGNED|NONE|NULL|N\/A|UNNAMED|TBD|NO ADDRESS|NOT ASSIGNED|UNAVAILABLE)\b/.test(
      upper(r.MainAddress),
    )
  )
    throw Error('Missing public property location')
  const line = [
    a.AddressLine1,
    a.PreDirection,
    a.AddressLine2,
    a.StreetType,
    a.PostDirection,
    a.UnitOrSuite,
    a.City,
    a.State,
    a.PostalCode,
  ].join(' ')
  if (norm(r.MainAddress).replace(' UNIT/SUITE: ', ' ') !== norm(line))
    throw Error('Conflicting street, unit or locality')
  const [postal_code, plus] = clean(a.PostalCode).split('-')
  return {
    street_number: number,
    street_name: upper(a.AddressLine2),
    street_suffix_type: title(clean(a.StreetType)) || null,
    street_pre_directional_text: upper(a.PreDirection) || null,
    street_post_directional_text: upper(a.PostDirection) || null,
    city_name: upper(a.City),
    state_code: 'VA',
    postal_code,
    plus_four_postal_code: plus || null,
    unit_identifier: unit || null,
    route_number: null,
    county_name: 'Richmond city',
    country_code: 'US',
  }
}

async function request(tools, route, json) {
  const response = await tools.http.request({
    method: json ? 'POST' : 'GET',
    url: root + route,
    headers: json ? { ...tenant, 'content-type': 'application/json' } : tenant,
    ...(json ? { json } : {}),
  })
  if (response.status !== 200) throw Error('Permit HTTP ' + response.status)
  const data = response.json()
  if (!data.Success && !(data.StatusCode === 204 && data.Result === null))
    throw Error('Permit request failed for ' + route)
  return { response, result: data.Result }
}
export async function list({ from, to, params = {}, tools }) {
  if (
    Object.keys(params).length ||
    !/^\d{4}-\d\d-\d\d$/.test(from) ||
    !/^\d{4}-\d\d-\d\d$/.test(to) ||
    new Date(from + 'T00:00:00Z').toISOString().slice(0, 10) !== from ||
    new Date(to + 'T00:00:00Z').toISOString().slice(0, 10) !== to ||
    from > to
  )
    throw Error('Use issue dates only')
  const { result: criteria } = await request(tools, 'search/criteria')
  if (!criteria?.PermitCriteria) throw Error('Missing search criteria')
  const rows = [],
    seen = new Set()
  let total = 0,
    excluded = 0
  for (
    let day = from;
    day <= to;
    day = new Date(Date.parse(day + 'T00:00:00Z') + 86400000)
      .toISOString()
      .slice(0, 10)
  ) {
    let count
    for (let page = 1; ; page++) {
      const paging = {
        PageNumber: page,
        PageSize: 50,
        SortBy: 'PermitNumber.keyword',
        SortAscending: true,
      }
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
          IssueDateTo: day + 'T00:00:00',
        },
      })
      if (!r) {
        if (page > 1) throw Error('Missing permit page')
        break
      }
      if (
        !Number.isInteger(r.TotalFound) ||
        r.TotalFound < 0 ||
        (page > 1 && r.TotalFound !== count) ||
        !Array.isArray(r.EntityResults)
      )
        throw Error('Unexpected permit count')
      count = r.TotalFound
      if (page === 1) total += count
      for (const {
        CaseId,
        CaseNumber,
        IssueDate,
        ModuleName,
        CaseType,
        MainParcel,
      } of r.EntityResults) {
        if (ModuleName !== 2 || !CaseType)
          throw Error('Not a permit search result')
        if (
          !MainParcel ||
          !/^(?:\d{7}_)?[CEWNS](?!0{10}$)\d{10}$/.test(MainParcel)
        ) {
          if (seen.has(CaseId.toLowerCase()) || IssueDate?.slice(0, 10) !== day)
            throw Error('Invalid unlinked permit')
          seen.add(CaseId.toLowerCase())
          excluded++
          continue
        }
        const row = { CaseId, CaseNumber, IssueDate, MainParcel }
        check(row)
        if (IssueDate.slice(0, 10) !== day || seen.has(CaseId.toLowerCase()))
          throw Error('Out-of-range or duplicate permit')
        seen.add(CaseId.toLowerCase())
        if (
          !isWork(CaseNumber) ||
          /certificate|^notice\b|^sign-off|^zoning verification/i.test(CaseType)
        )
          excluded++
        else rows.push(row)
      }
      if (seen.size === total) break
      if (!r.EntityResults.length || page >= r.TotalPages || seen.size > total)
        throw Error('Incomplete permit results')
    }
  }
  return {
    rows,
    portal_total: total,
    listed_count: rows.length,
    truncated: false,
    gaps: excluded
      ? [excluded + ' row(s) without a supported PIN or work permit excluded']
      : [],
  }
}

export async function fetch({ input, params = {}, tools }) {
  if (Object.keys(params).length) throw Error('Only permit list rows accepted')
  check(input)
  const key = { EntityId: input.CaseId, ModuleId: 1 }
  const { response, result: r } = await request(
    tools,
    'permits/permitdetail',
    key,
  )
  // List times are Richmond local time. Detail times are UTC.
  const t = Date.parse(r?.IssueDate)
  const y = new Date(t).getUTCFullYear()
  const sunday = (m, d, h) =>
    Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 7) && t < sunday(10, 1, 6) ? 4 : 5
  if (
    r?.PermitId?.toLowerCase() !== input.CaseId.toLowerCase() ||
    r.PermitNumber !== input.CaseNumber ||
    clean(r.MainParcelNumber) !== input.MainParcel ||
    !/Z$/.test(r.IssueDate) ||
    y < 2007 ||
    t - hours * 3600000 !== Date.parse(input.IssueDate + 'Z') ||
    !r.MainAddress?.trim() ||
    !r.PermitType ||
    !r.MainAddressInfo?.AddressLine2?.trim() ||
    !r.MainAddressInfo?.City?.trim() ||
    /\b(UNK|UNKNOWN|VACANT|NONE|NULL|TBD|UNASSIGNED|UNAVAILABLE|NO ADDRESS)\b/i.test(
      r.MainAddress,
    ) ||
    !r.MainAddressInfo ||
    r.MainAddressInfo.AddressProtected
  )
    throw Error('Conflicting permit or missing public location')
  parcel(r)
  address(r)
  if (
    !isWork(r.PermitNumber) ||
    r.IsLoggedIn !== false ||
    r.Issued !== true ||
    /certificate|^notice\b|^sign-off|^zoning verification/i.test(r.PermitType)
  )
    throw Error('Expected an issued work permit')
  await tools.capture.save(
    [
      'permit',
      input.CaseId,
      input.CaseNumber,
      input.IssueDate.slice(0, 10),
      input.MainParcel,
    ]
      .join('-')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-'),
    response,
  )
  for (const section of ['inspections']) {
    const { response, result } = await request(
      tools,
      'entity/' + section + '/search/search',
      {
        ...key,
        PageNumber: 1,
        PageSize: 50,
        SortField: '',
        IsSortedInAscendingOrder: true,
      },
    )
    if (
      result !== null &&
      (!Array.isArray(result) ||
        result.length >= 50 ||
        result.some(
          (row) =>
            row.ModuleId !== 1 ||
            row.EntityId?.toLowerCase() !== input.CaseId.toLowerCase(),
        ))
    )
      throw Error('Unexpected or incomplete ' + section)
    await tools.capture.save(section, response)
  }
}
