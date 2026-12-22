// City of Homewood, AL EnerGov Civic Self-Service (public, anonymous). Lists issued permits by
// issue date and captures each permit's detail, fee summary, contacts and inspections.
const host = 'cityofhomewoodal-energovweb.tylerhost.net'
const root = 'https://' + host + '/apps/selfservice/api/energov/'
const tenant = {
  tenantId: '1',
  'Tyler-TenantUrl': 'cityofhomewoodalprod',
  'Tyler-Tenant-Culture': 'en-US',
}
// Search rows use local time (US Central). Detail timestamps are UTC.
const standardOffset = 6
const excluded =
  /Code (?:Case|Violation|Enforcement)|License|Registration|Appeal|Administrative|Zoning|Certificate of Occupancy|Business|Special Event|Rental|Yard Sale/i
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const day = /^\d{4}-\d\d-\d\d$/
const localTime = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/
function utcOffset(t) {
  const y = new Date(t).getUTCFullYear()
  const sunday = (m, d, h) =>
    Date.UTC(y, m, d + ((7 - new Date(Date.UTC(y, m, d)).getUTCDay()) % 7), h)
  return t >= sunday(2, 8, 2 + standardOffset) && t < sunday(10, 1, 1 + standardOffset)
    ? standardOffset - 1
    : standardOffset
}
function check(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'CaseId,CaseNumber,IssueDate' ||
    typeof row.CaseId !== 'string' ||
    !guid.test(row.CaseId) ||
    typeof row.CaseNumber !== 'string' ||
    !/^[A-Z0-9][-A-Z0-9.]* *$/i.test(row.CaseNumber) ||
    typeof row.IssueDate !== 'string' ||
    !localTime.test(row.IssueDate) ||
    new Date(Date.parse(row.IssueDate + 'Z')).toISOString().slice(0, 19) !==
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
    Object.keys(params ?? {}).length ||
    !day.test(from) ||
    !day.test(to) ||
    from > to ||
    [from, to].some((x) => new Date(x).toISOString().slice(0, 10) !== x)
  )
    throw Error('Use issue dates only')
  const { result: criteria } = await request(tools, 'search/criteria')
  if (!criteria?.PermitCriteria) throw Error('Permit search template unavailable')
  const rows = [],
    seen = new Set(),
    size = 100
  let total, pages
  for (let page = 1; page === 1 || page <= pages; page++) {
    const paging = {
      PageNumber: page,
      PageSize: size,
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
        IssueDateFrom: from + 'T00:00:00',
        IssueDateTo: to + 'T23:59:59.999',
      },
    })
    if (!r) {
      if (page > 1) throw Error('Missing permit page')
      total = 0
      break
    }
    if (
      !Number.isInteger(r.TotalFound) ||
      r.TotalFound < 0 ||
      (total !== undefined && r.TotalFound !== total) ||
      !Array.isArray(r.EntityResults) ||
      r.EntityResults.length !== Math.min(size, r.TotalFound - (page - 1) * size)
    )
      throw Error('Incomplete or changing permit search')
    total = r.TotalFound
    pages = Math.ceil(total / size)
    for (const { CaseId, CaseNumber, IssueDate, CaseType } of r.EntityResults) {
      const row = { CaseId, CaseNumber, IssueDate }
      check(row)
      const date = IssueDate.slice(0, 10)
      if (date < from || date > to || seen.has(CaseId.toLowerCase()))
        throw Error('Out-of-range or duplicate permit')
      seen.add(CaseId.toLowerCase())
      if (excluded.test(String(CaseType ?? ''))) continue
      rows.push(row)
    }
  }
  if (seen.size !== total) throw Error('Truncated permit search')
  return {
    rows,
    portal_total: total,
    excluded_non_permit: total - rows.length,
    listed_count: rows.length,
    truncated: false,
    gaps: [],
  }
}

export async function fetch({ input, params = {}, tools, ...extra }) {
  if (Object.keys(extra).length || Object.keys(params ?? {}).length)
    throw Error('Only permit list rows accepted')
  check(input)
  const key = { EntityId: input.CaseId, ModuleId: 1 }
  const { response, result: r } = await request(tools, 'permits/permitdetail', key)
  const t = Date.parse(r?.IssueDate)
  if (
    r?.PermitId?.toLowerCase() !== input.CaseId.toLowerCase() ||
    r.PermitNumber !== input.CaseNumber ||
    !r.Issued ||
    !/Z$/.test(r.IssueDate) ||
    new Date(t).getUTCFullYear() < 1990 ||
    t - utcOffset(t) * 3600000 !== Date.parse(input.IssueDate + 'Z') ||
    excluded.test(String(r.PermitType ?? '')) ||
    r.MainAddressInfo?.AddressProtected
  )
    throw Error('Conflicting, protected or non-permit record')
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
