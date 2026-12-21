// Chester County Health Department, Citizen Self Service. Public tenant.
const root = 'https://energovprod.chesco.org/energov_prod/SelfService/api/energov/'
const tenant = { tenantId: '1', 'Tyler-TenantUrl': 'home', 'Tyler-Tenant-Culture': 'en-US' }
const guid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const supported = (type) =>
  /^HD - (?:Well Permit|Sewage Permit) - .+/i.test(type) &&
  !/Inspection|Test Only|Transfer|Application Only/i.test(type)
const upi = (pin) => typeof pin === 'string' && /^\d{1,2}-[A-Z0-9]+(?:[.-][A-Z0-9]+)+$/.test(pin)
function eastern(stamp) {
  if (!stamp) return null
  const time = Date.parse(stamp),
    year = new Date(time).getUTCFullYear()
  if (
    !Number.isFinite(time) ||
    year < 2007 ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(stamp) ||
    new Date(time).toISOString().slice(0, 19) !== stamp.slice(0, 19)
  )
    throw Error('Invalid UTC timestamp')
  const sunday = (month, day, hour) =>
    Date.UTC(year, month, day + ((7 - new Date(Date.UTC(year, month, day)).getUTCDay()) % 7), hour)
  const offset = time >= sunday(2, 8, 7) && time < sunday(10, 1, 6) ? 4 : 5
  return new Date(time - offset * 3600000).toISOString()
}
function validate(r, id) {
  const a = r?.MainAddressInfo
  if (
    !guid.test(id) ||
    r?.PermitId?.toLowerCase() !== id.toLowerCase() ||
    typeof r.PermitNumber !== 'string' ||
    !/^[-A-Z0-9.]+$/i.test(r.PermitNumber) ||
    !r.IssueDate ||
    r.Issued !== true ||
    !supported(r.PermitType) ||
    !upi(r.MainParcelNumber)
  )
    throw Error('Expected issued Chester well or sewage permit')
  if (
    !r.MainAddress ||
    !a ||
    a.AddressProtected ||
    a.AddressType !== 'Site Location' ||
    a.State !== 'PA' ||
    (a.ParcelNumber && a.ParcelNumber !== r.MainParcelNumber)
  )
    throw Error('Missing or conflicting public site')
}

function check(row) {
  if (
    !row ||
    Object.keys(row).sort().join() !== 'CaseId,CaseNumber,IssueDate' ||
    !guid.test(row.CaseId) ||
    typeof row.CaseNumber !== 'string' ||
    !/^[-A-Z0-9.]+$/i.test(row.CaseNumber) ||
    typeof row.IssueDate !== 'string' ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?$/.test(row.IssueDate) ||
    new Date(row.IssueDate + 'Z').toISOString().slice(0, 19) !== row.IssueDate.slice(0, 19)
  )
    throw Error('Expected original permit row')
}
async function get(tools, path, json) {
  const response = await tools.http.request({
    url: root + path,
    method: json ? 'POST' : 'GET',
    headers: json ? { ...tenant, 'content-type': 'application/json' } : tenant,
    ...(json ? { json } : {}),
  })
  if (response.status !== 200) throw Error('Chester permit HTTP ' + response.status)
  const data = response.json()
  if (!data.Success && !(data.StatusCode === 204 && data.Result === null))
    throw Error('Invalid permit service response')
  return { response, result: data.Result }
}
export async function list({ from, to, params = {}, tools, ...other }) {
  if (
    Object.keys(params).length ||
    Object.keys(other).length ||
    from > to ||
    [from, to].some(
      (d) =>
        !/^\d{4}-\d\d-\d\d$/.test(d) ||
        new Date(d).toISOString().slice(0, 10) !== d ||
        d < '2007-01-01',
    )
  )
    throw Error('Use only issue dates from 2007 onward')
  const { result: criteria } = await get(tools, 'search/criteria')
  if (!criteria?.PermitCriteria) throw Error('Missing search criteria')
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
      const { result: r } = await get(tools, 'search/search', {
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
      if (r === null && page === 1) break
      if (
        !Number.isInteger(r?.TotalFound) ||
        r.TotalFound < 0 ||
        (page > 1 && count !== r.TotalFound) ||
        !Array.isArray(r.EntityResults) ||
        r.EntityResults.length !== Math.min(50, r.TotalFound - 50 * (page - 1))
      )
        throw Error('Incomplete permit search')
      count = r.TotalFound
      if (page === 1) total += count
      for (const {
        CaseId,
        CaseNumber,
        IssueDate,
        CaseType,
        MainParcel,
        ModuleName,
        Address,
      } of r.EntityResults) {
        if (
          ModuleName !== 2 ||
          !guid.test(CaseId) ||
          IssueDate?.slice(0, 10) !== day ||
          seen.has(CaseId.toLowerCase())
        )
          throw Error('Conflicting search result')
        seen.add(CaseId.toLowerCase())
        if (
          !supported(CaseType) ||
          !upi(MainParcel) ||
          Address?.AddressTypeName !== 'Site Location' ||
          Address.AddressProtected
        )
          continue
        const row = { CaseId, CaseNumber, IssueDate }
        check(row)
        rows.push(row)
      }
      if (page * 50 >= count) break
    }
  }
  return { rows, portal_total: total, listed_count: rows.length, truncated: false, gaps: [] }
}
export async function fetch({ input, params = {}, tools, ...other }) {
  if (Object.keys(params).length || Object.keys(other).length)
    throw Error('Only permit rows accepted')
  check(input)
  const key = { EntityId: input.CaseId, ModuleId: 1 }
  const { response, result: r } = await get(tools, 'permits/permitdetail', key)
  validate(r, input.CaseId)
  if (
    r.PermitNumber !== input.CaseNumber ||
    eastern(r.IssueDate) !== new Date(input.IssueDate + 'Z').toISOString()
  )
    throw Error('Permit number or issue date differs from list')
  await tools.capture.save('permit', response)
}
