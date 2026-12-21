const root = 'https://barrowcountyga-energovweb.tylerhost.net/apps/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  tenantName: 'Barrow County, GA',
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
    !/^[-A-Z0-9.]+$/i.test(row.CaseNumber) ||
    typeof row.IssueDate !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(row.IssueDate) ||
    !Number.isFinite(Date.parse(row.IssueDate + 'Z'))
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
    certificates = 0
  for (
    let day = from;
    day <= to;
    day = new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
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
      count = r.TotalFound
      if (page === 1) total += count
      for (const { CaseId, CaseNumber, IssueDate, ModuleName, CaseType } of r.EntityResults) {
        if (ModuleName !== 2 || !CaseType) throw Error('Not a permit search result')
        const row = { CaseId, CaseNumber, IssueDate }
        check(row)
        if (IssueDate.slice(0, 10) !== day || seen.has(CaseId.toLowerCase()))
          throw Error('Out-of-range or duplicate permit')
        seen.add(CaseId.toLowerCase())
        if (/certificate of occupancy/i.test(CaseType)) certificates++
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
    gaps: certificates ? [certificates + ' occupancy certificate(s) excluded from work permits'] : [],
  }
}

export async function fetch({ input, params = {}, tools }) {
  if (Object.keys(params).length) throw Error('Only permit list rows accepted')
  check(input)
  const key = { EntityId: input.CaseId, ModuleId: 1 }
  const { response, result: r } = await request(tools, 'permits/permitdetail', key)
  // List times are Barrow local time. Detail times are UTC.
  const t = Date.parse(r?.IssueDate)
  const y = new Date(t).getUTCFullYear()
  const sunday = (m, d, h) => Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 7) && t < sunday(10, 1, 6) ? 4 : 5
  if (
    r?.PermitId?.toLowerCase() !== input.CaseId.toLowerCase() ||
    r.PermitNumber !== input.CaseNumber ||
    !/Z$/.test(r.IssueDate) ||
    y < 2007 ||
    t - hours * 3600000 !== Date.parse(input.IssueDate + 'Z') ||
    !r.MainAddress?.trim() ||
    !/^[1-9]\d*[A-Z]?$/i.test(r.MainAddressInfo?.AddressLine1?.trim() || '') ||
    !r.MainAddressInfo?.AddressLine2?.trim() ||
    !r.MainAddressInfo?.City?.trim() ||
    /\b(UNK|UNKNOWN|VACANT|NONE|NULL|TBD|UNASSIGNED|UNAVAILABLE|NO ADDRESS)\b/i.test(r.MainAddress) ||
    !r.MainAddressInfo ||
    r.MainAddressInfo.AddressProtected
  )
    throw Error('Conflicting permit or missing public location')
  if (!r.Issued || /certificate of occupancy/i.test(r.PermitType))
    throw Error('Expected an issued work permit')
  await tools.capture.save(
    ['permit', input.CaseId, input.CaseNumber, input.IssueDate.slice(0, 10)]
      .join('-')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-'),
    response,
  )
}
