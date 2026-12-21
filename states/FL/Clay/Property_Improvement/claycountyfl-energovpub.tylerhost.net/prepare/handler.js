const root = 'https://claycountyfl-energovpub.tylerhost.net/apps/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  tenantName: 'Clay County, FL',
  'Tyler-TenantUrl': 'ClayCountyFL',
  'Tyler-Tenant-Culture': 'en-US',
}
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
function validDay(day) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  )
}
function check(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'CaseId,CaseNumber,IssueDate' ||
    typeof row.CaseId !== 'string' ||
    !guid.test(row.CaseId) ||
    typeof row.CaseNumber !== 'string' ||
    !/^[-_A-Z0-9.]+$/i.test(row.CaseNumber) ||
    typeof row.IssueDate !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(row.IssueDate) ||
    !validDay(row.IssueDate.slice(0, 10)) ||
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
  if (Object.keys(params).length || !validDay(from) || !validDay(to) || from > to)
    throw Error('Use issue dates only')
  const { result: criteria } = await request(tools, 'search/criteria')
  const rows = [],
    seen = new Set()
  let total = 0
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
      for (const { CaseId, CaseNumber, IssueDate } of r.EntityResults) {
        const row = { CaseId, CaseNumber, IssueDate }
        check(row)
        if (IssueDate.slice(0, 10) !== day || seen.has(CaseId.toLowerCase()))
          throw Error('Out-of-range or duplicate permit')
        seen.add(CaseId.toLowerCase())
        rows.push(row)
      }
      if (rows.length === total) break
      if (!r.EntityResults.length || page >= r.TotalPages || rows.length > total)
        throw Error('Incomplete permit results')
    }
  }
  return { rows, portal_total: total, listed_count: rows.length, truncated: false, gaps: [] }
}

export async function fetch({ input, params = {}, tools }) {
  if (Object.keys(params).length) throw Error('Only permit list rows accepted')
  check(input)
  const key = { EntityId: input.CaseId, ModuleId: 1 }
  const { response, result: r } = await request(tools, 'permits/permitdetail', key)
  // List times are Clay local time. Detail times are UTC.
  const t = Date.parse(r?.IssueDate)
  const y = new Date(t).getUTCFullYear()
  const sunday = (m, d, h) => Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  const hours = t >= sunday(2, 8, 7) && t < sunday(10, 1, 6) ? 4 : 5
  if (
    r?.PermitId?.toLowerCase() !== input.CaseId.toLowerCase() ||
    r.PermitNumber !== input.CaseNumber ||
    !r.Issued ||
    !/Z$/.test(r.IssueDate) ||
    y < 2007 ||
    t - hours * 3600000 !== Date.parse(input.IssueDate + 'Z') ||
    !r.MainAddress ||
    !r.MainAddressInfo ||
    r.MainAddressInfo.AddressProtected
  )
    throw Error('Conflicting permit or missing public location')
  await tools.capture.save('permit', response)
  const fees = await request(tools, 'entity/fees/search/summary', key)
  if (!Number.isFinite(fees.result?.TotalFee)) throw Error('Missing permit fee summary')
  await tools.capture.save('fees', fees.response)
  for (const section of ['contacts', 'inspections']) {
    const { response, result } = await request(tools, 'entity/' + section + '/search/search', {
      ...key,
      PageNumber: 1,
      PageSize: 50,
      SortField: '',
      IsSortedInAscendingOrder: true,
    })
    if (result !== null && (!Array.isArray(result) || result.length >= 50))
      throw Error('Unexpected or incomplete ' + section)
    await tools.capture.save(section, response)
  }
}
