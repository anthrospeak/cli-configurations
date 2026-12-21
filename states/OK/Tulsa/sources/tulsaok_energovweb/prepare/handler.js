// Tulsa assigns 14-digit parcel numbers. The city also extends into other counties.
const tulsaParcel = (value) =>
  typeof value === 'string' && /^(?!0{14}$)\d{14}$/.test(value)
const permitType = (value) =>
  /^(?:Building(?:\b|:)|Demolition|Electrical|Plumbing|Mechanical|Fire (?:Alarm|Suppression|Sprinkler)|Roofing|Fence|Swimming Pool|Solar)/i.test(
    value,
  ) &&
  !/Certificate|Registration|Appeal|License|Administrative|Verification|Occupancy|Inspection Only/i.test(
    value,
  )
const root =
  'https://tulsaok-energovweb.tylerhost.net/apps/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  'Tyler-TenantUrl': 'home',
  'Tyler-Tenant-Culture': 'en-US',
}
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
function check(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'CaseId,CaseNumber,IssueDate' ||
    typeof row.CaseId !== 'string' ||
    !guid.test(row.CaseId) ||
    typeof row.CaseNumber !== 'string' ||
    !/^[-A-Z0-9.]+ *$/i.test(row.CaseNumber) ||
    typeof row.IssueDate !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(row.IssueDate) ||
    !Number.isFinite(Date.parse(row.IssueDate + 'Z')) ||
    new Date(row.IssueDate + 'Z').toISOString().slice(0, 19) !==
      row.IssueDate.slice(0, 19)
  )
    throw Error('Expected one issued permit row')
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
export async function list({ from, to, params = {}, tools, ...extra }) {
  if (
    Object.keys(extra).length ||
    Object.keys(params).length ||
    !/^\d{4}-\d\d-\d\d$/.test(from) ||
    !/^\d{4}-\d\d-\d\d$/.test(to) ||
    from > to ||
    [from, to].some((x) => new Date(x).toISOString().slice(0, 10) !== x)
  )
    throw Error('Use issue dates only')
  const { result: criteria } = await request(tools, 'search/criteria')
  const rows = [],
    seen = new Set()
  let total = 0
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
          IssueDateTo: day + 'T23:59:59.999',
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
      if (
        r.EntityResults.length !== Math.min(50, r.TotalFound - (page - 1) * 50)
      )
        throw Error('Incomplete date list')
      count = r.TotalFound
      if (page === 1) total += count
      for (const {
        CaseId,
        CaseNumber,
        IssueDate,
        CaseType,
        MainParcel,
        Address,
        ModuleName,
      } of r.EntityResults) {
        if (ModuleName !== 2) throw Error('Unexpected non-permit search result')
        const row = { CaseId, CaseNumber, IssueDate }

        if (
          !guid.test(CaseId) ||
          !IssueDate ||
          IssueDate.slice(0, 10) !== day ||
          seen.has(CaseId.toLowerCase())
        )
          throw Error('Out-of-range or duplicate permit')
        seen.add(CaseId.toLowerCase())
        if (
          !permitType(CaseType) ||
          !tulsaParcel(MainParcel) ||
          Address?.AddressTypeName !== 'Site Address' ||
          Address.IsMain !== true ||
          Address.StateName !== 'OK'
        )
          continue
        check(row)
        rows.push(row)
      }
      if (seen.size === total) break
      if (!r.EntityResults.length || page >= r.TotalPages || seen.size > total)
        throw Error('Incomplete permit results')
    }
  }
  return {
    rows,
    portal_total: total,
    excluded: total - rows.length,
    listed_count: rows.length,
    truncated: false,
    gaps: [],
  }
}

export async function fetch({ input, params = {}, tools, ...extra }) {
  if (Object.keys(extra).length || Object.keys(params).length)
    throw Error('Only permit list rows accepted')
  check(input)
  const key = { EntityId: input.CaseId, ModuleId: 1 }
  const { response, result: r } = await request(
    tools,
    'permits/permitdetail',
    key,
  )
  // List times are Tulsa local time. Detail times are UTC.
  const t = Date.parse(r?.IssueDate)
  const y = new Date(t).getUTCFullYear()
  const sunday = (m, d, h) =>
    Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 8) && t < sunday(10, 1, 7) ? 5 : 6
  if (
    r?.PermitId?.toLowerCase() !== input.CaseId.toLowerCase() ||
    r.PermitNumber !== input.CaseNumber ||
    y < 2007 ||
    t - hours * 3600000 !== Date.parse(input.IssueDate + 'Z') ||
    !r.Issued ||
    !tulsaParcel(r.MainParcelNumber) ||
    !permitType(r.PermitType) ||
    !r.MainAddress ||
    r.MainAddressInfo?.State !== 'OK' ||
    (r.MainAddressInfo?.ParcelNumber &&
      r.MainAddressInfo.ParcelNumber !== r.MainParcelNumber) ||
    !r.MainAddressInfo ||
    r.MainAddressInfo.AddressProtected ||
    r.MainAddressInfo.AddressType !== 'Site Address'
  )
    throw Error('Conflicting permit or missing public location')
  await tools.capture.save('permit', response)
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
    if (result !== null && (!Array.isArray(result) || result.length >= 50))
      throw Error('Unexpected or incomplete ' + section)
    await tools.capture.save(section, response)
  }
}
